"""Proportional CPU busy-time attribution (explicit proxy, never direct metering)."""
from __future__ import annotations

from ..domain import (
    Attribution,
    EnergyKind,
    EnergyQuantity,
    WorkloadUsage,
    WorkloadUsageStatus,
)

__all__ = ["allocate_by_cpu_busy_time"]

_BLOCKING_STATES = frozenset({
    WorkloadUsageStatus.IDENTITY_UNAVAILABLE,
    WorkloadUsageStatus.IDENTITY_CHANGED,
    WorkloadUsageStatus.PROVENANCE_CHANGED,
    WorkloadUsageStatus.PROCESS_TREE_INCOMPLETE,
    WorkloadUsageStatus.CPU_TIME_UNAVAILABLE,
    WorkloadUsageStatus.CPU_TIME_NONMONOTONIC,
})


def allocate_by_cpu_busy_time(
    incremental: EnergyQuantity | None,
    usage: WorkloadUsage | None,
    reasons: list[str] | None = None,
) -> Attribution | None:
    """Allocate incremental energy by ``workload_cpu_s / system_busy_cpu_s``."""
    reasons = reasons if reasons is not None else []
    if incremental is None:
        reasons.append("attribution_requires_incremental_energy")
        return None
    if usage is None:
        reasons.append("workload_usage_unavailable")
        return None
    if usage.status in _BLOCKING_STATES:
        reasons.append(f"workload_usage_{usage.status.value}")
        return None
    w, busy = usage.workload_cpu_s, usage.system_busy_cpu_s
    if w is None or busy is None or busy <= 0:
        reasons.append("cpu_time_share_unavailable_or_zero_denominator")
        return None
    if w > busy:
        reasons.append("workload_cpu_time_exceeds_system_busy_cpu_time")
        return None
    share = w / busy
    is_gpu_domain = "gpu" in incremental.domain.lower()
    notes = [
        "allocation proxy, not direct process-level energy measurement",
        "model uncertainty not quantified",
        f"inputs: workload_cpu_s={w:.6f}, system_busy_cpu_s={busy:.6f}, share={share:.6f}",
        f"process_identity={usage.process_identity or 'unknown'}, usage_provenance={usage.provenance}",
    ]
    if is_gpu_domain:
        notes.append("warning: CPU busy-time ratio does not directly measure GPU SM/memory execution share")
    allocated = EnergyQuantity(
        incremental.joules * share,
        EnergyKind.ATTRIBUTED,
        "cpu_busy_time_proportional_allocation",
        incremental.domain,
        None,
        ("incremental_energy", "workload_cpu_s", "system_busy_cpu_s"),
        tuple(notes),
    )
    return Attribution(
        allocated,
        share,
        "workload_cpu_s/system_busy_cpu_s",
        (
            "Assumes energy share is proportional to CPU busy-time share; complete worker child tree "
            "verified when status=observed, and GPU execution is not captured by CPU busy-time."
        ),
    )
