"""Process-tree attribution (allocation model proxy, never direct process metering)."""
from __future__ import annotations

from .allocator import allocate_by_cpu_busy_time
from .observation import (
    ProcessTreeObservation,
    ProcessTreeSnapshot,
    ProcessTreeUsageObserver,
    SystemProcessTreeUsageObserver,
    WindowsProcessTreeUsageObserver,
)
from .process_tree import (
    ProcInfo,
    WorkerDelta,
    WorkerProc,
    build_process_tree,
    build_worker_tree,
    read_process_table,
    read_worker_cpu_times,
    stray_runners,
    worker_cpu_delta,
)

__all__ = [
    "ProcInfo",
    "ProcessTreeObservation",
    "ProcessTreeSnapshot",
    "ProcessTreeUsageObserver",
    "SystemProcessTreeUsageObserver",
    "WindowsProcessTreeUsageObserver",
    "WorkerDelta",
    "WorkerProc",
    "allocate_by_cpu_busy_time",
    "build_process_tree",
    "build_worker_tree",
    "read_process_table",
    "read_worker_cpu_times",
    "stray_runners",
    "worker_cpu_delta",
]
