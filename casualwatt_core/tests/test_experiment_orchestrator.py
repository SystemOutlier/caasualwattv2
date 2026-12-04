"""Tests for PairedExperimentOrchestrator, schema validation, cold-load isolation, and CSV raw_status."""
from __future__ import annotations

import csv
import io
import json
from pathlib import Path
import tempfile
import unittest

from casualwatt.domain import BaselineSnapshot, EnergyReading, WorkloadUsage, WorkloadUsageStatus
from casualwatt.measurement import (
    CandidateSpec,
    ExperimentConfig,
    ExperimentTaskSpec,
    PairedExperimentOrchestrator,
    ValidationRule,
)
from casualwatt.ports import WorkloadObserver


class _StaticObserver(WorkloadObserver):
    def begin(self, workload_id: str) -> object:
        return workload_id

    def finish(self, observation: object) -> WorkloadUsage:
        del observation
        return WorkloadUsage(
            workload_cpu_s=1.0,
            system_busy_cpu_s=2.0,
            process_identity="10:1.0",
            provenance="test",
            status=WorkloadUsageStatus.OBSERVED,
        )


class _StaticBaseline:
    def current(self, *, session_id: str, method: str, domain: str) -> BaselineSnapshot | None:
        return BaselineSnapshot(
            power_w=10.0,
            method=method,
            domain=domain,
            session_id=session_id,
            profile_id="prof-1",
            uncertainty_w=0.2,
            stability="stable",
        )


class _MeterSource:
    method = "mock-emi"
    domain = "cpu_package"
    counter_id = "pkg0"

    def __init__(self) -> None:
        self.t = 0.0
        self.e = 0.0

    def advance(self, dt: float, watts: float) -> None:
        self.t += dt
        self.e += dt * watts

    def read(self) -> EnergyReading:
        return EnergyReading(
            value_j=self.e,
            monotonic_s=self.t,
            method=self.method,
            domain=self.domain,
            counter_id=self.counter_id,
            uncertainty_j=0.1,
            wall_time_utc="2026-12-03T12:00:00Z",
        )


class ExperimentOrchestratorTests(unittest.TestCase):
    def test_paired_experiment_cold_load_warmup_schema_and_pareto(self) -> None:
        meter = _MeterSource()
        phases_seen: list[str] = []

        def executor(cand: CandidateSpec, task: ExperimentTaskSpec, phase: str) -> dict[str, object]:
            phases_seen.append(f"{phase}:{cand.candidate_id}")
            if cand.candidate_id == "fast_model":
                meter.advance(1.0, 25.0)
                if task.task_id == "json_task":
                    return {"text": '{"cpu": "M3", "tdp_watts": 30}'}
                return {"text": "def quicksort(): return 42"}
            meter.advance(2.0, 45.0)
            if task.task_id == "json_task":
                return {"text": "not json"}
            return {"text": "def quicksort(): return 42"}

        with tempfile.TemporaryDirectory() as tmp:
            from casualwatt.measurement import runner as runner_mod

            orig_runner = runner_mod.MeasurementRunner

            class _RunnerWithBaseline(orig_runner):
                def __init__(self, **kw):
                    kw["baseline_provider"] = _StaticBaseline()
                    super().__init__(**kw)

            from casualwatt.measurement import experiment as exp_mod

            prev_runner = exp_mod.MeasurementRunner
            exp_mod.MeasurementRunner = _RunnerWithBaseline
            try:
                orch = PairedExperimentOrchestrator(
                    observer=_StaticObserver(),
                    source_factory=lambda: meter,
                    workload_executor=executor,
                    sleeper=lambda _s: None,
                )
                cfg = ExperimentConfig(
                    experiment_id="exp-paired-01",
                    candidates=(
                        CandidateSpec("fast_model", "Fast 1B", model="llama3.2:1b"),
                        CandidateSpec("heavy_model", "Heavy 14B", model="phi4:14b"),
                    ),
                    tasks=(
                        ExperimentTaskSpec(
                            task_id="json_task",
                            prompt="Output JSON",
                            validation_rule=ValidationRule(
                                mode="json_keys", required_json_keys=("cpu", "tdp_watts")
                            ),
                        ),
                        ExperimentTaskSpec(
                            task_id="code_task",
                            prompt="Write Python",
                            validation_rule=ValidationRule(mode="regex", regex_pattern=r"def\s+\w+"),
                        ),
                    ),
                    replicates=2,
                    warmup_runs=1,
                    include_isolated_cold_load=True,
                    output_dir=tmp,
                )
                summary = orch.run(cfg)
            finally:
                exp_mod.MeasurementRunner = prev_runner

            self.assertEqual(summary.warmup_count, 2)
            self.assertEqual(len(summary.cold_load_results), 2)
            self.assertEqual(summary.total_measured_runs, 8)
            self.assertEqual(summary.candidate_summaries["fast_model"]["accuracy_scored"], 1.0)
            self.assertEqual(summary.candidate_summaries["heavy_model"]["accuracy_scored"], 0.5)
            self.assertIn("fast_model", summary.pareto_frontier_ids)
            self.assertTrue(Path(summary.summary_path).is_file())
            csv_text = Path(summary.csv_path).read_text(encoding="utf-8")
            rows = list(csv.DictReader(io.StringIO(csv_text)))
            self.assertEqual(len(rows), 8)
            self.assertIn("raw_status", rows[0])
            self.assertIn("quality_verdict", rows[0])

    def test_validation_rule_fails_closed_and_guards_redos(self) -> None:
        from casualwatt.evaluation.records import EvaluationOutcome

        with self.assertRaises(ValueError):
            ValidationRule(mode="non_existent_mode")
        with self.assertRaises(ValueError):
            ValidationRule(mode="regex", regex_pattern="(a+)+b")
        with self.assertRaises(ValueError):
            ValidationRule(mode="regex", regex_pattern="")

        num_rule = ValidationRule(mode="numeric", expected_number=100.0, abs_tol=0.01, rel_tol=0.01)
        self.assertEqual(num_rule.evaluate("Result is 100.8")[0], True)
        self.assertEqual(num_rule.evaluate("Result is 105.0")[0], False)

        bayes_rule = ValidationRule(
            mode="bayesian_distribution",
            expected_distribution={"Direct": 0.42, "Comprehensive": 0.58},
            distribution_tol=0.02,
        )
        self.assertEqual(bayes_rule.evaluate('{"Direct": 0.42, "Comprehensive": 0.58}')[0], True)
        self.assertEqual(bayes_rule.evaluate('{"Direct": 0.80, "Comprehensive": 0.20}')[0], False)
        self.assertEqual(bayes_rule.evaluate_outcome("ABSTAIN")[0], EvaluationOutcome.ABSTAINED)


if __name__ == "__main__":
    unittest.main()
