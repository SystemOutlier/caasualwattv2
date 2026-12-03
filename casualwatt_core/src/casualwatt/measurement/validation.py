"""Descriptive comparison of independent energy sources on one boundary."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from math import hypot

from ..domain import EnergyReading


@dataclass(frozen=True, slots=True)
class CounterInterval:
    start: EnergyReading
    end: EnergyReading
    physical_boundary: str

    def __post_init__(self) -> None:
        if not self.physical_boundary.strip():
            raise ValueError("physical_boundary is required")
        if (self.start.counter_id, self.start.method, self.start.domain) != (
            self.end.counter_id,
            self.end.method,
            self.end.domain,
        ):
            raise ValueError("counter identity, method and domain must remain constant")
        if self.end.monotonic_s <= self.start.monotonic_s:
            raise ValueError("counter interval duration must be positive")
        if self.end.value_j < self.start.value_j:
            raise ValueError("counter interval energy must not decrease")

    @property
    def energy_j(self) -> float:
        return self.end.value_j - self.start.value_j

    @property
    def duration_s(self) -> float:
        return self.end.monotonic_s - self.start.monotonic_s

    @property
    def uncertainty_j(self) -> float | None:
        if self.start.uncertainty_j is None or self.end.uncertainty_j is None:
            return None
        return hypot(self.start.uncertainty_j, self.end.uncertainty_j)


@dataclass(frozen=True, slots=True)
class SourceComparison:
    primary_method: str
    reference_method: str
    domain: str
    physical_boundary: str
    primary_energy_j: float
    reference_energy_j: float
    signed_difference_j: float
    relative_difference_percent: float | None
    primary_duration_s: float
    reference_duration_s: float
    start_time_offset_s: float | None
    end_time_offset_s: float | None
    combined_uncertainty_j: float | None
    uncertainty_assumption: str
    verdict: str = "descriptive_only"
    source_independence: str = "declared methods differ; physical independence is unverified"

    def as_dict(self) -> dict:
        return {
            "schema_version": "casualwatt.source-comparison/1",
            "primary_method": self.primary_method,
            "reference_method": self.reference_method,
            "domain": self.domain,
            "physical_boundary": self.physical_boundary,
            "primary_energy_j": self.primary_energy_j,
            "reference_energy_j": self.reference_energy_j,
            "signed_difference_j": self.signed_difference_j,
            "relative_difference_percent": self.relative_difference_percent,
            "primary_duration_s": self.primary_duration_s,
            "reference_duration_s": self.reference_duration_s,
            "start_time_offset_s": self.start_time_offset_s,
            "end_time_offset_s": self.end_time_offset_s,
            "combined_uncertainty_j": self.combined_uncertainty_j,
            "uncertainty_assumption": self.uncertainty_assumption,
            "verdict": self.verdict,
            "source_independence": self.source_independence,
        }


def compare_counter_intervals(
    primary: CounterInterval, reference: CounterInterval
) -> SourceComparison:
    """Compare deltas without choosing an acceptance threshold or changing method."""
    if primary.start.method == reference.start.method:
        raise ValueError("primary and reference must declare distinct methods")
    if primary.start.domain != reference.start.domain:
        raise ValueError("source domains differ; their energies are not directly comparable")
    if primary.physical_boundary != reference.physical_boundary:
        raise ValueError("physical boundaries differ; their energies are not directly comparable")
    difference = primary.energy_j - reference.energy_j
    relative = (
        difference / abs(reference.energy_j) * 100.0
        if reference.energy_j != 0
        else None
    )
    u_primary, u_reference = primary.uncertainty_j, reference.uncertainty_j
    combined_u = (
        hypot(u_primary, u_reference)
        if u_primary is not None and u_reference is not None
        else None
    )
    return SourceComparison(
        primary_method=primary.start.method,
        reference_method=reference.start.method,
        domain=primary.start.domain,
        physical_boundary=primary.physical_boundary,
        primary_energy_j=primary.energy_j,
        reference_energy_j=reference.energy_j,
        signed_difference_j=difference,
        relative_difference_percent=relative,
        primary_duration_s=primary.duration_s,
        reference_duration_s=reference.duration_s,
        start_time_offset_s=_utc_offset(primary.start.wall_time_utc, reference.start.wall_time_utc),
        end_time_offset_s=_utc_offset(primary.end.wall_time_utc, reference.end.wall_time_utc),
        combined_uncertainty_j=combined_u,
        uncertainty_assumption=(
            "root-sum-square assumes independent standard uncertainty estimates at all four edges; "
            "absent if any edge omits uncertainty"
        ),
    )


def _utc_offset(primary: str | None, reference: str | None) -> float | None:
    if primary is None or reference is None:
        return None
    left = datetime.fromisoformat(primary.replace("Z", "+00:00"))
    right = datetime.fromisoformat(reference.replace("Z", "+00:00"))
    if left.utcoffset() is None or right.utcoffset() is None:
        return None
    return (left - right).total_seconds()
