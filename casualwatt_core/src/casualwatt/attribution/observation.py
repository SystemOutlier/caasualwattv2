"""Platform-neutral and OS process-tree observation contract adapters."""
from __future__ import annotations

from dataclasses import dataclass
from math import isfinite
from typing import Callable

from ..domain import WorkloadUsage, WorkloadUsageStatus
from .process_tree import (
    ProcInfo,
    WorkerProc,
    build_process_tree,
    read_process_table,
    read_worker_cpu_times,
)


@dataclass(frozen=True, slots=True)
class ProcessTreeSnapshot:
    """One cumulative CPU-time snapshot supplied by a platform adapter."""

    identity: str | None
    workload_cpu_s: float | None
    system_busy_cpu_s: float | None
    process_alive: bool | None
    provenance: str
    process_identities: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        if self.identity is not None and not self.identity.strip():
            raise ValueError("identity must be non-empty when supplied")
        if not self.provenance.strip():
            raise ValueError("provenance is required")
        if any(not item.strip() for item in self.process_identities):
            raise ValueError("process identities must be non-empty")
        if self.process_alive is not None and not isinstance(self.process_alive, bool):
            raise ValueError("process_alive must be bool or None")
        for name in ("workload_cpu_s", "system_busy_cpu_s"):
            value = getattr(self, name)
            if value is not None:
                value = float(value)
                if not isfinite(value) or value < 0:
                    raise ValueError(f"{name} must be finite and non-negative")
                object.__setattr__(self, name, value)


@dataclass(frozen=True, slots=True)
class ProcessTreeObservation:
    workload_id: str
    before: ProcessTreeSnapshot


class ProcessTreeUsageObserver:
    """Derive CPU-time deltas from two same-identity injected snapshots."""

    def __init__(self, snapshot: Callable[[str], ProcessTreeSnapshot]):
        self._snapshot = snapshot

    def begin(self, workload_id: str) -> ProcessTreeObservation:
        if not workload_id.strip():
            raise ValueError("workload_id is required")
        return ProcessTreeObservation(workload_id, self._snapshot(workload_id))

    def finish(self, observation: object) -> WorkloadUsage:
        if not isinstance(observation, ProcessTreeObservation):
            raise TypeError("finish() requires a ProcessTreeObservation from begin()")
        after = self._snapshot(observation.workload_id)
        before = observation.before
        if before.identity is None or after.identity is None:
            missing_at = []
            if before.identity is None:
                missing_at.append("start")
            if after.identity is None:
                missing_at.append("finish")
            return self._unavailable(
                WorkloadUsageStatus.IDENTITY_UNAVAILABLE,
                tuple(f"process_identity_unavailable_at_{stage}" for stage in missing_at),
                before,
                after,
            )
        if before.identity != after.identity:
            return self._unavailable(
                WorkloadUsageStatus.IDENTITY_CHANGED,
                ("process_identity_changed_during_workload",),
                before,
                after,
            )
        if before.provenance != after.provenance:
            return self._unavailable(
                WorkloadUsageStatus.PROVENANCE_CHANGED,
                ("process_observer_provenance_changed",),
                before,
                after,
                identity=before.identity,
            )

        disappeared = set(before.process_identities) - set(after.process_identities)

        workload_cpu_s, workload_error = self._delta(
            before.workload_cpu_s, after.workload_cpu_s, "workload_cpu_time"
        )
        system_busy_cpu_s, system_error = self._delta(
            before.system_busy_cpu_s, after.system_busy_cpu_s, "system_busy_cpu_time"
        )
        errors = tuple(error for error in (workload_error, system_error) if error)
        if disappeared:
            errors += ("processes_disappeared_between_snapshots",)
        if any("nonmonotonic" in error for error in errors):
            status = WorkloadUsageStatus.CPU_TIME_NONMONOTONIC
        elif disappeared:
            status = WorkloadUsageStatus.PROCESS_TREE_INCOMPLETE
            workload_cpu_s = None
        elif errors:
            status = WorkloadUsageStatus.CPU_TIME_UNAVAILABLE
        elif after.process_alive is False:
            status = WorkloadUsageStatus.PROCESS_TERMINATED
        elif after.process_alive is None:
            status = WorkloadUsageStatus.PROCESS_STATE_UNAVAILABLE
            errors = ("process_state_unavailable_at_finish",)
        else:
            status = WorkloadUsageStatus.OBSERVED
        return WorkloadUsage(
            workload_cpu_s=workload_cpu_s,
            system_busy_cpu_s=system_busy_cpu_s,
            process_identity=before.identity,
            provenance=after.provenance,
            status=status,
            reasons=errors,
        )

    @staticmethod
    def _delta(before: float | None, after: float | None, label: str):
        if before is None or after is None:
            return None, f"{label}_unavailable"
        delta = after - before
        if delta < 0:
            return None, f"{label}_nonmonotonic"
        return delta, None

    @staticmethod
    def _unavailable(status, reasons, before, after, *, identity=None):
        provenance = (
            before.provenance
            if before.provenance == after.provenance
            else "mixed_process_observer_provenance"
        )
        return WorkloadUsage(
            workload_cpu_s=None,
            system_busy_cpu_s=None,
            process_identity=identity,
            provenance=provenance,
            status=status,
            reasons=reasons,
        )


def _read_system_busy_cpu_s() -> float | None:
    """Return cumulative busy CPU seconds across logical CPUs (Windows + Linux)."""
    try:
        import psutil
        counters = psutil.cpu_times(percpu=True)
    except (ImportError, OSError):
        return None
    if not counters:
        return None
    busy_fields = ("user", "nice", "system", "irq", "softirq", "interrupt", "dpc", "steal")
    total = 0.0
    for counter in counters:
        values = counter._asdict() if hasattr(counter, "_asdict") else vars(counter)
        selected = [float(values[name]) for name in busy_fields if name in values]
        if not selected:
            return None
        total += sum(selected)
    return total


class SystemProcessTreeUsageObserver(ProcessTreeUsageObserver):
    """Observe root + recursive descendants keyed by ``(pid, create_time)``."""

    provenance = "psutil-process-tree-v2"

    def __init__(
        self,
        *,
        root_pid: Callable[[str], int | None],
        process_table: Callable[[], list[ProcInfo]] = read_process_table,
        process_times: Callable[[list[WorkerProc]], dict[WorkerProc, float]] = read_worker_cpu_times,
        system_busy_cpu_s: Callable[[], float | None] = _read_system_busy_cpu_s,
    ):
        self._root_pid = root_pid
        self._process_table = process_table
        self._process_times = process_times
        self._system_busy = system_busy_cpu_s
        super().__init__(self._snapshot)

    def _snapshot(self, workload_id: str) -> ProcessTreeSnapshot:
        root_pid = self._root_pid(workload_id)
        busy_s = self._system_busy()
        if root_pid is None:
            return ProcessTreeSnapshot(None, None, busy_s, None, self.provenance)

        rows = self._process_table()
        root_row = next((row for row in rows if row.pid == root_pid), None)
        if root_row is None:
            return ProcessTreeSnapshot(None, None, busy_s, False, self.provenance)

        root = WorkerProc(root_row.pid, root_row.create_time, root_row.name)
        tree = build_process_tree(rows, root)
        times = self._process_times(tree)
        total_cpu_s = sum(times.values()) if len(times) == len(tree) else None
        identities = tuple(f"{item.pid}:{item.create_time:.6f}" for item in tree)
        return ProcessTreeSnapshot(
            identity=f"{root.pid}:{root.create_time:.6f}",
            workload_cpu_s=total_cpu_s,
            system_busy_cpu_s=busy_s,
            process_alive=True,
            provenance=self.provenance,
            process_identities=identities,
        )


WindowsProcessTreeUsageObserver = SystemProcessTreeUsageObserver
