"""Application composition runner for bounded workload energy runs."""
from __future__ import annotations

from dataclasses import replace
from typing import Callable

from ..domain import BaselineSnapshot, MeasurementResult
from ..ports import BaselineProvider, EnergySource, WorkloadObserver
from ..protocol.gating import MetrologicalGateConfig
from ..protocol.session import BaselineSessionWorkflow
from ..providers.factory import create_energy_source
from ..workloads.lifecycle import WorkloadLifecycleAdapter
from .service import MeasurementRequest, MeasurementService


class _NoBaselineProvider:
    def current(self, *, session_id: str, method: str, domain: str) -> BaselineSnapshot | None:
        return None


class MeasurementRunner:
    """Compose source, service, session workflow, and caller-owned workload hooks."""

    def __init__(
        self,
        *,
        observer: WorkloadObserver,
        baseline_provider: BaselineProvider | None = None,
        source_factory: Callable[[], EnergySource] = create_energy_source,
        baseline_session_factory: Callable[
            [MeasurementRequest, EnergySource], BaselineSessionWorkflow
        ]
        | None = None,
        gate_config: MetrologicalGateConfig | None = None,
    ):
        self._observer = observer
        self._baselines = (
            baseline_provider if baseline_provider is not None else _NoBaselineProvider()
        )
        self._source_factory = source_factory
        self._baseline_session_factory = baseline_session_factory
        self._gate_config = gate_config

    def run(
        self,
        request: MeasurementRequest,
        *,
        prepare: Callable[[], object],
        start: Callable[[], object],
        completion: Callable[[], object],
        cleanup: Callable[[], object],
    ) -> MeasurementResult:
        source = self._source_factory()
        close_error = None
        try:
            baseline_session = (
                self._baseline_session_factory(request, source)
                if self._baseline_session_factory is not None
                else None
            )
            service = MeasurementService(
                source,
                self._baselines,
                self._observer,
                gate_config=self._gate_config,
            )
            lifecycle = WorkloadLifecycleAdapter(
                prepare=prepare,
                start=start,
                completion=completion,
                cleanup=cleanup,
            )
            result = service.execute(
                request,
                lifecycle,
                baseline_session=baseline_session,
            )
        finally:
            close = getattr(source, "close", None)
            if callable(close):
                try:
                    close()
                except Exception as exc:
                    close_error = f"{type(exc).__name__}: {exc}"
        if close_error is not None:
            errors = dict(result.errors)
            errors["source_close"] = close_error
            result = replace(result, errors=errors)
        return result
