"""Multi-run paired experiment orchestrator with cold-load isolation, schema validation, and Pareto synthesis."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
import json
from pathlib import Path
import random
import re
import sys
import tempfile
import time
from typing import Any, Callable, Mapping
from uuid import uuid4

from ..domain import MeasurementResult, MeasurementStatus
from ..evaluation.paired_statistics import PairedTaskObservation, compare_paired_candidates
from ..evaluation.pareto import ParetoCandidate, pareto_frontier
from ..evaluation.records import EvaluationOutcome, EvaluationRecord, summarize_evaluations
from ..ports import EnergySource, WorkloadObserver
from ..providers.factory import create_energy_source
from ..storage.export import measurement_results_csv
from ..storage.journal import CanonicalRunStore, RunManifest
from ..workloads.ollama import OllamaBackend
from ..workloads.subprocess_adapter import SubprocessWorkloadAdapter
from .runner import MeasurementRunner
from .service import MeasurementRequest


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


_SUPPORTED_VALIDATION_MODES = frozenset({
    "non_empty",
    "exact",
    "exact_normalized",
    "substring",
    "regex",
    "numeric",
    "json_keys",
    "json_exact",
    "bayesian_distribution",
})

_NESTED_QUANTIFIER_RE = re.compile(r"\([^)]*[+*][^)]*\)[+*?{]")


def _compile_safe_regex(pattern: str, *, case_sensitive: bool) -> re.Pattern[str]:
    if len(pattern) > 512:
        raise ValueError("regex_pattern exceeds maximum safe length of 512 characters")
    if _NESTED_QUANTIFIER_RE.search(pattern):
        raise ValueError("regex_pattern contains unsafe nested quantifiers")
    flags = 0 if case_sensitive else re.IGNORECASE
    try:
        return re.compile(pattern, flags)
    except re.error as exc:
        raise ValueError(f"invalid regex_pattern: {exc}") from exc


def _extract_json_candidate(cleaned: str) -> str:
    fenced = re.search(r"```(?:json)?\s*([\s\S]*?)```", cleaned, re.IGNORECASE)
    if fenced:
        return fenced.group(1).strip()
    return cleaned


@dataclass(frozen=True, slots=True)
class ValidationRule:
    """Fail-closed declarative output validator for benchmark and schema suites."""

    mode: str = "non_empty"
    required_json_keys: tuple[str, ...] = ()
    regex_pattern: str | None = None
    expected_substring: str | None = None
    expected_text: str | None = None
    expected_number: float | None = None
    abs_tol: float = 0.01
    rel_tol: float = 0.005
    require_integer: bool = False
    precision_decimals: int | None = None
    expected_json: Mapping[str, Any] | None = None
    expected_distribution: Mapping[str, float] | None = None
    distribution_tol: float = 0.02
    case_sensitive: bool = False

    def __post_init__(self) -> None:
        if self.mode not in _SUPPORTED_VALIDATION_MODES:
            raise ValueError(f"unsupported validation_rule.mode: {self.mode!r}")
        if self.mode == "regex":
            if not (self.regex_pattern and self.regex_pattern.strip()):
                raise ValueError("regex mode requires a non-empty regex_pattern")
            _compile_safe_regex(self.regex_pattern, case_sensitive=self.case_sensitive)
        elif self.mode == "substring" and not (self.expected_substring and self.expected_substring.strip()):
            raise ValueError("substring mode requires expected_substring")
        elif self.mode in {"exact", "exact_normalized"} and not (self.expected_text and self.expected_text.strip()):
            raise ValueError(f"{self.mode} mode requires expected_text")
        elif self.mode == "numeric" and self.expected_number is None:
            raise ValueError("numeric mode requires expected_number")
        elif self.mode == "json_exact" and not isinstance(self.expected_json, Mapping):
            raise ValueError("json_exact mode requires expected_json mapping")
        elif self.mode == "bayesian_distribution" and not isinstance(self.expected_distribution, Mapping):
            raise ValueError("bayesian_distribution mode requires expected_distribution mapping")

    def evaluate_outcome(self, text: str) -> tuple[EvaluationOutcome, str]:
        cleaned = (text or "").strip()
        if not cleaned:
            return EvaluationOutcome.INCORRECT, "empty_output"
        if self.mode not in _SUPPORTED_VALIDATION_MODES:
            return EvaluationOutcome.ABSTAINED, f"unsupported_validation_mode:{self.mode}"

        if cleaned.upper() in {"ABSTAIN", "UNVERIFIED", "NOT_EVALUATED"} and self.mode != "non_empty":
            return EvaluationOutcome.ABSTAINED, "explicit_abstention"

        if self.mode == "non_empty":
            return EvaluationOutcome.CORRECT, "non_empty_output"

        if self.mode == "exact":
            expected = (self.expected_text or "").strip()
            matched = cleaned == expected if self.case_sensitive else cleaned.lower() == expected.lower()
            return (
                EvaluationOutcome.CORRECT if matched else EvaluationOutcome.INCORRECT,
                "exact_matched" if matched else "exact_mismatch",
            )

        if self.mode == "exact_normalized":
            norm_out = " ".join(cleaned.split())
            norm_exp = " ".join((self.expected_text or "").strip().split())
            matched = norm_out == norm_exp if self.case_sensitive else norm_out.lower() == norm_exp.lower()
            return (
                EvaluationOutcome.CORRECT if matched else EvaluationOutcome.INCORRECT,
                "exact_normalized_matched" if matched else "exact_normalized_mismatch",
            )

        if self.mode == "substring":
            if not self.expected_substring:
                return EvaluationOutcome.ABSTAINED, "missing_expected_substring"
            haystack = cleaned if self.case_sensitive else cleaned.lower()
            needle = self.expected_substring if self.case_sensitive else self.expected_substring.lower()
            matched = needle in haystack
            return (
                EvaluationOutcome.CORRECT if matched else EvaluationOutcome.INCORRECT,
                "substring_matched" if matched else "substring_mismatch",
            )

        if self.mode == "regex":
            if not self.regex_pattern:
                return EvaluationOutcome.ABSTAINED, "missing_regex_pattern"
            try:
                compiled = _compile_safe_regex(self.regex_pattern, case_sensitive=self.case_sensitive)
            except ValueError:
                return EvaluationOutcome.ABSTAINED, "invalid_or_unsafe_regex_pattern"
            matched = bool(compiled.search(cleaned))
            return (
                EvaluationOutcome.CORRECT if matched else EvaluationOutcome.INCORRECT,
                "regex_matched" if matched else "regex_mismatch",
            )

        if self.mode == "numeric":
            if self.expected_number is None:
                return EvaluationOutcome.ABSTAINED, "missing_expected_number"
            numbers = re.findall(r"[-+]?\d[\d,]*(?:\.\d+)?", cleaned)
            if not numbers:
                return EvaluationOutcome.INCORRECT, "numeric_not_found"
            raw_num = numbers[-1].replace(",", "")
            try:
                measured = float(raw_num)
            except ValueError:
                return EvaluationOutcome.INCORRECT, "numeric_parse_failed"
            if self.require_integer and not measured.is_integer():
                return EvaluationOutcome.INCORRECT, "numeric_integer_required"
            if self.precision_decimals is not None:
                measured = round(measured, self.precision_decimals)
            expected = float(self.expected_number)
            tol = max(abs(self.abs_tol), abs(self.rel_tol) * abs(expected))
            matched = abs(measured - expected) <= tol
            return (
                EvaluationOutcome.CORRECT if matched else EvaluationOutcome.INCORRECT,
                "numeric_matched" if matched else "numeric_out_of_tolerance",
            )

        if self.mode == "json_keys":
            candidate = _extract_json_candidate(cleaned)
            try:
                parsed = json.loads(candidate)
            except Exception as exc:
                return EvaluationOutcome.INCORRECT, f"invalid_json:{type(exc).__name__}"
            if not isinstance(parsed, dict):
                return EvaluationOutcome.INCORRECT, "json_root_not_object"
            missing = [k for k in self.required_json_keys if k not in parsed]
            if missing:
                return EvaluationOutcome.INCORRECT, f"missing_json_keys:{','.join(missing)}"
            return EvaluationOutcome.CORRECT, "json_schema_matched"

        if self.mode == "json_exact":
            if not isinstance(self.expected_json, Mapping):
                return EvaluationOutcome.ABSTAINED, "missing_expected_json"
            candidate = _extract_json_candidate(cleaned)
            try:
                parsed = json.loads(candidate)
            except Exception as exc:
                return EvaluationOutcome.INCORRECT, f"invalid_json:{type(exc).__name__}"
            if not isinstance(parsed, dict):
                return EvaluationOutcome.INCORRECT, "json_root_not_object"
            if parsed == dict(self.expected_json):
                return EvaluationOutcome.CORRECT, "json_exact_matched"
            return EvaluationOutcome.INCORRECT, "json_exact_mismatch"

        if self.mode == "bayesian_distribution":
            if not isinstance(self.expected_distribution, Mapping):
                return EvaluationOutcome.ABSTAINED, "missing_expected_distribution"
            candidate = _extract_json_candidate(cleaned)
            try:
                parsed = json.loads(candidate)
            except Exception as exc:
                return EvaluationOutcome.INCORRECT, f"invalid_json:{type(exc).__name__}"
            if not isinstance(parsed, dict):
                return EvaluationOutcome.INCORRECT, "bayesian_root_not_object"
            total_prob = 0.0
            for key, expected_p in self.expected_distribution.items():
                if key not in parsed:
                    return EvaluationOutcome.INCORRECT, f"missing_distribution_state:{key}"
                try:
                    val = float(parsed[key])
                except (TypeError, ValueError):
                    return EvaluationOutcome.INCORRECT, f"non_numeric_probability:{key}"
                if not (0.0 <= val <= 1.0):
                    return EvaluationOutcome.INCORRECT, f"probability_out_of_bounds:{key}"
                total_prob += val
                if abs(val - float(expected_p)) > self.distribution_tol:
                    return EvaluationOutcome.INCORRECT, f"posterior_mae_exceeded:{key}"
            if abs(total_prob - 1.0) > max(self.distribution_tol, 0.02):
                return EvaluationOutcome.INCORRECT, "distribution_sum_not_one"
            return EvaluationOutcome.CORRECT, "bayesian_distribution_matched"

        return EvaluationOutcome.ABSTAINED, f"unsupported_validation_mode:{self.mode}"

    def evaluate(self, text: str) -> tuple[bool, str]:
        outcome, reason = self.evaluate_outcome(text)
        return outcome is EvaluationOutcome.CORRECT, reason


@dataclass(frozen=True, slots=True)
class ExperimentTaskSpec:
    task_id: str
    prompt: str
    category: str = "general"
    validation_rule: ValidationRule = field(default_factory=ValidationRule)
    metadata: Mapping[str, Any] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class CandidateSpec:
    candidate_id: str
    label: str
    backend_type: str = "ollama"  # ollama | subprocess | custom
    model: str | None = None
    command: tuple[str, ...] = ()
    configuration: Mapping[str, Any] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class ExperimentConfig:
    experiment_id: str
    candidates: tuple[CandidateSpec, ...]
    tasks: tuple[ExperimentTaskSpec, ...]
    replicates: int = 2
    warmup_runs: int = 1
    include_isolated_cold_load: bool = False
    include_isolated_teardown: bool = False
    teardown_power_tail_s: float = 2.0
    cooldown_s: float = 0.0
    shuffle_candidates: bool = True
    seed: int = 20261202
    energy_basis: str = "incremental_energy"
    dataset_id: str = "custom-schema"
    dataset_revision: str = "v1"
    split: str = "eval"
    scorer_id: str = "schema-validator"
    scorer_version: str = "1.0"
    output_dir: str = "casualwatt_v2_runs"


@dataclass(frozen=True, slots=True)
class ExperimentSummary:
    experiment_id: str
    created_at_utc: str
    candidate_summaries: dict[str, dict[str, Any]]
    paired_comparisons: list[dict[str, Any]]
    pareto_frontier_ids: list[str]
    cold_load_results: list[dict[str, Any]]
    warmup_count: int
    total_measured_runs: int
    summary_path: str
    csv_path: str
    teardown_results: list[dict[str, Any]] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return {
            "schema_version": "casualwatt.experiment-summary/2",
            "experiment_id": self.experiment_id,
            "created_at_utc": self.created_at_utc,
            "candidate_summaries": self.candidate_summaries,
            "paired_comparisons": self.paired_comparisons,
            "pareto_frontier_ids": self.pareto_frontier_ids,
            "cold_load_results": self.cold_load_results,
            "teardown_results": self.teardown_results,
            "warmup_count": self.warmup_count,
            "total_measured_runs": self.total_measured_runs,
            "summary_path": self.summary_path,
            "csv_path": self.csv_path,
        }


class PairedExperimentOrchestrator:
    """Execute paired multi-run benchmarks with isolated cold-load/warm-up and statistical synthesis."""

    def __init__(
        self,
        *,
        observer: WorkloadObserver,
        source_factory: Callable[[], EnergySource] = create_energy_source,
        baseline_session_factory: Callable[[MeasurementRequest, EnergySource], object] | None = None,
        workload_executor: Callable[[CandidateSpec, ExperimentTaskSpec, str], Mapping[str, Any]] | None = None,
        sleeper: Callable[[float], None] = time.sleep,
    ) -> None:
        self._observer = observer
        self._source_factory = source_factory
        self._baseline_session_factory = baseline_session_factory
        self._workload_executor = workload_executor
        self._sleeper = sleeper

    def _run_workload(self, candidate: CandidateSpec, task: ExperimentTaskSpec, phase: str) -> dict[str, Any]:
        if self._workload_executor is not None:
            return dict(self._workload_executor(candidate, task, phase))
        if candidate.backend_type == "subprocess":
            adapter = SubprocessWorkloadAdapter(list(candidate.command))
            adapter.prepare()
            adapter.start()
            try:
                outcome = adapter.complete()
            finally:
                adapter.cleanup()
            return {"text": outcome.stdout, "returncode": outcome.returncode}
        model_name = candidate.model or candidate.candidate_id
        backend = OllamaBackend(host=candidate.configuration.get("ollama_host"))
        if phase == "teardown":
            return backend.unload_model(model_name)
        outcome = backend.run(
            model=model_name,
            prompt=task.prompt,
            temperature=float(candidate.configuration.get("temperature", 0.0)),
            num_predict=int(candidate.configuration.get("num_predict", 160)),
        )
        return {
            "text": outcome.get("text", ""),
            "prompt_tokens": outcome.get("prompt_tokens", 0),
            "completion_tokens": outcome.get("completion_tokens", 0),
            "load_duration_s": outcome.get("load_duration_s", 0.0),
            "prompt_eval_duration_s": outcome.get("prompt_eval_duration_s", 0.0),
            "eval_duration_s": outcome.get("eval_duration_s", 0.0),
        }

    def run(self, config: ExperimentConfig) -> ExperimentSummary:
        if not config.candidates:
            raise ValueError("at least one candidate is required")
        if not config.tasks:
            raise ValueError("at least one task is required")
        if config.replicates < 1:
            raise ValueError("replicates must be >= 1")

        out_root = Path(config.output_dir)
        exp_dir = out_root / config.experiment_id
        exp_dir.mkdir(parents=True, exist_ok=True)
        store = CanonicalRunStore(out_root)
        rng = random.Random(config.seed)

        cold_load_records: list[dict[str, Any]] = []
        warmup_executed = 0

        if config.include_isolated_cold_load:
            first_task = config.tasks[0]
            for cand in config.candidates:
                run_id = f"{config.experiment_id}-cold-{cand.candidate_id}-{uuid4().hex[:6]}"
                src = self._source_factory()
                method = getattr(src, "method", "unknown")
                domain = getattr(src, "domain", "unknown")
                counter_id = getattr(src, "counter_id", "unknown")
                close = getattr(src, "close", None)
                if callable(close):
                    close()
                req = MeasurementRequest(
                    workload_id=f"cold-{cand.candidate_id}",
                    method=method,
                    domain=domain,
                    session_id=f"sess-cold-{uuid4().hex[:8]}",
                    result_id=f"res-cold-{uuid4().hex[:8]}",
                    run_id=run_id,
                    configuration={"phase": "isolated_cold_load", "candidate": cand.candidate_id},
                )
                runner = MeasurementRunner(
                    observer=self._observer,
                    source_factory=self._source_factory,
                    baseline_session_factory=self._baseline_session_factory,
                )
                def _prepare_cold(c: CandidateSpec = cand) -> None:
                    if self._workload_executor is None and c.backend_type == "ollama":
                        model_name = c.model or c.candidate_id
                        OllamaBackend(host=c.configuration.get("ollama_host")).unload_model(model_name)

                res = runner.run(
                    req,
                    prepare=_prepare_cold,
                    start=lambda: None,
                    completion=lambda c=cand, t=first_task: self._run_workload(c, t, "cold_load"),
                    cleanup=lambda: None,
                )
                store.create_run(
                    RunManifest(
                        run_id=run_id,
                        experiment_id=config.experiment_id,
                        protocol_version=req.protocol_version,
                        created_at_utc=_utc_now(),
                        software_commit="casualwatt-v2",
                        host_fingerprint="orchestrator",
                        platform="PairedExperimentOrchestrator",
                        platform_version=sys.platform,
                        source={"method": method, "domain": domain, "counter_id": counter_id},
                        configuration={"phase": "isolated_cold_load", "candidate_id": cand.candidate_id},
                    )
                )
                store.append_result(res)
                cold_load_records.append(res.as_dict())
                if config.cooldown_s > 0:
                    self._sleeper(config.cooldown_s)

        for _ in range(max(0, config.warmup_runs)):
            first_task = config.tasks[0]
            for cand in config.candidates:
                self._run_workload(cand, first_task, "warmup")
                warmup_executed += 1

        all_results: list[MeasurementResult] = []
        results_by_cand: dict[str, list[MeasurementResult]] = {c.candidate_id: [] for c in config.candidates}
        evals_by_cand: dict[str, list[EvaluationRecord]] = {c.candidate_id: [] for c in config.candidates}
        paired_observations: list[PairedTaskObservation] = []

        for rep_idx in range(1, config.replicates + 1):
            rep_id = f"rep-{rep_idx:02d}"
            for task in config.tasks:
                order = list(config.candidates)
                if config.shuffle_candidates and len(order) > 1:
                    rng.shuffle(order)
                for cand in order:
                    run_id = f"{config.experiment_id}-{cand.candidate_id}-{task.task_id}-{rep_id}-{uuid4().hex[:5]}"
                    workload_id = f"{cand.candidate_id}:{task.task_id}:{rep_id}"
                    captured: dict[str, Any] = {}

                    probe_src = self._source_factory()
                    method = getattr(probe_src, "method", "unknown")
                    domain = getattr(probe_src, "domain", "unknown")
                    counter_id = getattr(probe_src, "counter_id", "unknown")
                    close_fn = getattr(probe_src, "close", None)
                    if callable(close_fn):
                        close_fn()

                    req = MeasurementRequest(
                        workload_id=workload_id,
                        method=method,
                        domain=domain,
                        session_id=f"sess-{uuid4().hex[:8]}",
                        result_id=f"res-{uuid4().hex[:8]}",
                        run_id=run_id,
                        configuration={
                            "candidate_id": cand.candidate_id,
                            "task_id": task.task_id,
                            "replicate_id": rep_id,
                            **dict(cand.configuration),
                        },
                    )
                    runner = MeasurementRunner(
                        observer=self._observer,
                        source_factory=self._source_factory,
                        baseline_session_factory=self._baseline_session_factory,
                    )

                    def _exec(c: CandidateSpec = cand, t: ExperimentTaskSpec = task, box: dict[str, Any] = captured) -> None:
                        box.update(self._run_workload(c, t, "measured"))

                    res = runner.run(
                        req,
                        prepare=lambda: None,
                        start=lambda: None,
                        completion=_exec,
                        cleanup=lambda: None,
                    )
                    store.create_run(
                        RunManifest(
                            run_id=run_id,
                            experiment_id=config.experiment_id,
                            protocol_version=req.protocol_version,
                            created_at_utc=_utc_now(),
                            software_commit="casualwatt-v2",
                            host_fingerprint="orchestrator",
                            platform="PairedExperimentOrchestrator",
                            platform_version=sys.platform,
                            source={"method": method, "domain": domain, "counter_id": counter_id},
                            configuration=dict(req.configuration),
                        )
                    )
                    store.append_result(res)

                    output_text = str(captured.get("text") or "")
                    eval_outcome, reason_code = task.validation_rule.evaluate_outcome(output_text)
                    outcome = (
                        EvaluationOutcome.EXCLUDED
                        if res.status == MeasurementStatus.WORKLOAD_FAILED
                        else eval_outcome
                    )
                    artifact_id = f"out-{cand.candidate_id}-{task.task_id}-{rep_id}"
                    with tempfile.NamedTemporaryFile("w", encoding="utf-8", suffix=".json", delete=False) as tf:
                        json.dump({"text": output_text, "reason": reason_code, **captured}, tf)
                        temp_path = Path(tf.name)
                    try:
                        store.append_artifact(run_id, artifact_id, temp_path, media_type="application/json")
                    finally:
                        temp_path.unlink(missing_ok=True)

                    ev = EvaluationRecord(
                        evaluation_id=f"eval-{uuid4().hex[:10]}",
                        experiment_id=config.experiment_id,
                        run_id=run_id,
                        workload_id=workload_id,
                        task_id=task.task_id,
                        dataset_id=config.dataset_id,
                        dataset_revision=config.dataset_revision,
                        split=config.split,
                        scorer_id=config.scorer_id,
                        scorer_version=config.scorer_version,
                        outcome=outcome,
                        raw_output_artifact_id=artifact_id,
                        exclusion_reason="workload_failed" if outcome is EvaluationOutcome.EXCLUDED else None,
                    )
                    store.append_evaluation(ev)

                    all_results.append(res)
                    results_by_cand[cand.candidate_id].append(res)
                    evals_by_cand[cand.candidate_id].append(ev)

                    qty = getattr(res, config.energy_basis, None)
                    allow_signed = config.energy_basis == "incremental_energy"
                    if qty is not None and (allow_signed or qty.joules >= 0):
                        paired_observations.append(
                            PairedTaskObservation(
                                candidate_id=cand.candidate_id,
                                task_id=task.task_id,
                                replicate_id=rep_id,
                                correct=(
                                    True
                                    if outcome is EvaluationOutcome.CORRECT
                                    else (False if outcome is EvaluationOutcome.INCORRECT else None)
                                ),
                                energy_j=qty.joules,
                                energy_method=qty.method,
                                energy_domain=qty.domain,
                                allow_signed_energy=allow_signed,
                            )
                        )

                    if config.cooldown_s > 0:
                        self._sleeper(config.cooldown_s)

        teardown_records: list[dict[str, Any]] = []
        if config.include_isolated_teardown:
            first_task = config.tasks[0]
            tail_s = max(0.0, float(config.teardown_power_tail_s))
            for cand in config.candidates:
                run_id = f"{config.experiment_id}-teardown-{cand.candidate_id}-{uuid4().hex[:6]}"
                src = self._source_factory()
                method = getattr(src, "method", "unknown")
                domain = getattr(src, "domain", "unknown")
                counter_id = getattr(src, "counter_id", "unknown")
                close = getattr(src, "close", None)
                if callable(close):
                    close()
                req = MeasurementRequest(
                    workload_id=f"teardown-{cand.candidate_id}",
                    method=method,
                    domain=domain,
                    session_id=f"sess-teardown-{uuid4().hex[:8]}",
                    result_id=f"res-teardown-{uuid4().hex[:8]}",
                    run_id=run_id,
                    configuration={
                        "phase": "isolated_teardown",
                        "candidate": cand.candidate_id,
                        "teardown_power_tail_s": tail_s,
                    },
                )
                runner = MeasurementRunner(
                    observer=self._observer,
                    source_factory=self._source_factory,
                    baseline_session_factory=self._baseline_session_factory,
                )

                def _run_teardown(c: CandidateSpec = cand, t: ExperimentTaskSpec = first_task) -> dict[str, Any]:
                    out = self._run_workload(c, t, "teardown")
                    if tail_s > 0:
                        self._sleeper(tail_s)
                    return out

                res = runner.run(
                    req,
                    prepare=lambda: None,
                    start=lambda: None,
                    completion=_run_teardown,
                    cleanup=lambda: None,
                )
                store.create_run(
                    RunManifest(
                        run_id=run_id,
                        experiment_id=config.experiment_id,
                        protocol_version=req.protocol_version,
                        created_at_utc=_utc_now(),
                        software_commit="casualwatt-v2",
                        host_fingerprint="orchestrator",
                        platform="PairedExperimentOrchestrator",
                        platform_version=sys.platform,
                        source={"method": method, "domain": domain, "counter_id": counter_id},
                        configuration={
                            "phase": "isolated_teardown",
                            "candidate_id": cand.candidate_id,
                            "teardown_power_tail_s": tail_s,
                        },
                    )
                )
                store.append_result(res)
                teardown_records.append(res.as_dict())

        cand_summaries: dict[str, dict[str, Any]] = {}
        pareto_inputs: list[ParetoCandidate] = []
        for cand in config.candidates:
            summary = summarize_evaluations(
                evals_by_cand[cand.candidate_id],
                results_by_cand[cand.candidate_id],
                energy_basis=config.energy_basis,
            )
            cand_summaries[cand.candidate_id] = summary.as_dict()
            if (
                summary.accuracy_scored is not None
                and summary.accuracy_scored > 0
                and summary.energy_per_correct_answer_j is not None
                and summary.energy_method
                and summary.energy_domain
            ):
                coverage = (
                    summary.energy_coverage_count / summary.energy_eligible_count
                    if summary.energy_eligible_count > 0
                    else 0.0
                )
                pareto_inputs.append(
                    ParetoCandidate(
                        candidate_id=cand.candidate_id,
                        dataset_id=config.dataset_id,
                        dataset_revision=config.dataset_revision,
                        split=config.split,
                        scorer_id=config.scorer_id,
                        scorer_version=config.scorer_version,
                        energy_method=summary.energy_method,
                        energy_domain=summary.energy_domain,
                        accuracy_scored=summary.accuracy_scored,
                        coverage=coverage,
                        energy_per_correct_answer_j=summary.energy_per_correct_answer_j,
                        execution_target=cand.backend_type,
                    )
                )

        frontier_ids: list[str] = []
        if pareto_inputs:
            try:
                frontier_ids = [c.candidate_id for c in pareto_frontier(pareto_inputs).frontier]
            except ValueError:
                frontier_ids = []

        paired_comparisons: list[dict[str, Any]] = []
        if len(config.candidates) >= 2:
            ref_id = config.candidates[0].candidate_id
            for cand in config.candidates[1:]:
                pair_rows = [
                    row for row in paired_observations if row.candidate_id in {cand.candidate_id, ref_id}
                ]
                if pair_rows:
                    try:
                        cmp = compare_paired_candidates(
                            pair_rows,
                            candidate_id=cand.candidate_id,
                            reference_id=ref_id,
                            seed=config.seed,
                            resamples=200,
                        )
                        paired_comparisons.append(
                            {
                                "candidate_id": cmp.candidate_id,
                                "reference_id": cmp.reference_id,
                                "task_clusters": cmp.task_clusters,
                                "accuracy_scored_difference": cmp.accuracy_scored_difference,
                                "mean_energy_difference_j": cmp.mean_energy_difference_j,
                                "energy_per_correct_difference_j": cmp.energy_per_correct_difference_j,
                            }
                        )
                    except ValueError:
                        pass

        csv_path = exp_dir / "experiment_report.csv"
        csv_path.write_text(measurement_results_csv(all_results), encoding="utf-8")
        summary_path = exp_dir / "experiment_summary.json"
        summary = ExperimentSummary(
            experiment_id=config.experiment_id,
            created_at_utc=_utc_now(),
            candidate_summaries=cand_summaries,
            paired_comparisons=paired_comparisons,
            pareto_frontier_ids=frontier_ids,
            cold_load_results=cold_load_records,
            teardown_results=teardown_records,
            warmup_count=warmup_executed,
            total_measured_runs=len(all_results),
            summary_path=str(summary_path),
            csv_path=str(csv_path),
        )
        summary_path.write_text(json.dumps(summary.as_dict(), indent=2), encoding="utf-8")
        return summary
