"""Caller-owned workload lifecycle adapter."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Callable


@dataclass(frozen=True, slots=True)
class WorkloadStageFailure:
    stage: str
    error_type: str
    message: str


class WorkloadLifecycleError(RuntimeError):
    """One or more lifecycle hooks failed; all observed stages are retained."""

    def __init__(self, failures: tuple[WorkloadStageFailure, ...]):
        self.failures = failures
        summary = "; ".join(
            f"{item.stage}: {item.error_type}: {item.message}" for item in failures
        )
        super().__init__(summary)


class WorkloadLifecycleAdapter:
    """Expose prepare/start/completion/cleanup as one service-compatible call."""

    def __init__(
        self,
        *,
        prepare: Callable[[], object],
        start: Callable[[], object],
        completion: Callable[[], object],
        cleanup: Callable[[], object],
    ):
        self._prepare = prepare
        self._start = start
        self._completion = completion
        self._cleanup = cleanup

    def __call__(self) -> object:
        failures: list[WorkloadStageFailure] = []
        causes: list[Exception] = []
        result = None
        stage = "prepare"
        try:
            self._prepare()
            stage = "start"
            self._start()
            stage = "completion"
            result = self._completion()
        except Exception as exc:
            failures.append(self._failure(stage, exc))
            causes.append(exc)
        try:
            self._cleanup()
        except Exception as exc:
            failures.append(self._failure("cleanup", exc))
            causes.append(exc)
        if failures:
            raise WorkloadLifecycleError(tuple(failures)) from causes[0]
        return result

    @staticmethod
    def _failure(stage: str, exc: Exception) -> WorkloadStageFailure:
        return WorkloadStageFailure(stage, type(exc).__name__, str(exc))
