"""Agnostic workload execution adapters (caller-owned lifecycle, Ollama, subprocess)."""
from __future__ import annotations

from .harness import HarnessUnavailable, LMEvaluationHarnessBackend
from .lifecycle import WorkloadLifecycleAdapter, WorkloadLifecycleError, WorkloadStageFailure
from .ollama import InferenceOutcome, OllamaBackend
from .subprocess_adapter import SubprocessOutcome, SubprocessWorkloadAdapter

__all__ = [
    "HarnessUnavailable",
    "InferenceOutcome",
    "LMEvaluationHarnessBackend",
    "OllamaBackend",
    "SubprocessOutcome",
    "SubprocessWorkloadAdapter",
    "WorkloadLifecycleAdapter",
    "WorkloadLifecycleError",
    "WorkloadStageFailure",
]
