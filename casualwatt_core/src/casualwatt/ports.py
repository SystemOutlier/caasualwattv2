"""Hexagonal ports (protocols) implemented by platform, workload, scoring, and storage adapters."""
from __future__ import annotations

from typing import Protocol

from .domain import BaselineSnapshot, EnergyReading, WorkloadUsage


class Clock(Protocol):
    """Monotonic time and waiting supplied to time-bounded acquisition code."""

    def monotonic(self) -> float: ...
    def sleep(self, seconds: float) -> None: ...


class EnergySource(Protocol):
    """Cumulative energy counter for one explicit, non-overlapping domain."""

    def read(self) -> EnergyReading: ...


class BaselineProvider(Protocol):
    """Return the session-specific baseline candidate requested."""

    def current(self, *, session_id: str, method: str, domain: str) -> BaselineSnapshot | None: ...


class WorkloadObserver(Protocol):
    """Capture before/after process-tree state; never owns or kills processes."""

    def begin(self, workload_id: str) -> object: ...
    def finish(self, observation: object) -> WorkloadUsage: ...


class WorkloadAdapter(Protocol):
    """Agnostic workload execution port (CLI tools, Python modules, Ollama, external benchmarks)."""

    def prepare(self) -> object: ...
    def start(self) -> object: ...
    def complete(self) -> object: ...
    def cleanup(self) -> object: ...


class InferenceBackend(Protocol):
    """Run one bounded inference on a replaceable backend (Ollama, cloud API, harness)."""

    def run(
        self, *, model: str, prompt: str, temperature: float, num_predict: int
    ) -> dict[str, object]: ...
