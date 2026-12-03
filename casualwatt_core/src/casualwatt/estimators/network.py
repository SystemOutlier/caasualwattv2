"""Separate network transmission energy model (domain=network, kind=modelled)."""
from __future__ import annotations

from dataclasses import dataclass
from math import isfinite

from ..domain import EnergyKind, EnergyQuantity

__all__ = ["NetworkEnergyEstimator", "NetworkParams"]


@dataclass(frozen=True, slots=True)
class NetworkParams:
    """Caller-supplied network parameters (no unverified hardcoded constant)."""

    bytes_transferred: int
    joules_per_byte: float
    version: str = "network-v1"

    def __post_init__(self) -> None:
        if self.bytes_transferred < 0:
            raise ValueError("bytes_transferred must be non-negative")
        if not isfinite(float(self.joules_per_byte)) or self.joules_per_byte < 0:
            raise ValueError("joules_per_byte must be finite and non-negative")
        if not self.version.strip():
            raise ValueError("version is required")


class NetworkEnergyEstimator:
    method = "network-modelled"
    domain = "network"

    def estimate(self, params: NetworkParams) -> EnergyQuantity:
        total_j = float(params.bytes_transferred) * float(params.joules_per_byte)
        return EnergyQuantity(
            joules=total_j,
            kind=EnergyKind.MODELLED,
            method=self.method,
            domain=self.domain,
            uncertainty_j=None,
            inputs=("bytes_transferred", "joules_per_byte"),
            notes=(
                "modelled network estimate; separate boundary from cloud_server and client_hardware",
                "coefficient provenance is caller-supplied",
                f"version={params.version}",
            ),
        )
