"""Parametric prefill/decode analytical cloud energy model (domain=cloud_server)."""
from __future__ import annotations

from dataclasses import dataclass
from math import isfinite

from ..domain import EnergyKind, EnergyQuantity

__all__ = ["AnalyticalCloudEstimator", "AnalyticalParams"]


@dataclass(frozen=True, slots=True)
class AnalyticalParams:
    prefill_power_w: float
    decode_power_w: float
    prefill_duration_s: float
    decode_duration_s: float
    pue: float = 1.0
    version: str = "analytical-v1"

    def __post_init__(self) -> None:
        for name in (
            "prefill_power_w",
            "decode_power_w",
            "prefill_duration_s",
            "decode_duration_s",
            "pue",
        ):
            value = float(getattr(self, name))
            if not isfinite(value) or value < 0:
                raise ValueError(f"{name} must be finite and non-negative")
        if self.pue < 1.0:
            raise ValueError("pue must be >= 1.0")
        if not self.version.strip():
            raise ValueError("version is required")


class AnalyticalCloudEstimator:
    """SweetSpot-inspired prefill/decoding analytical model (kind=modelled)."""

    method = "analytical-prefill-decode"
    domain = "cloud_server"

    def estimate(self, params: AnalyticalParams) -> EnergyQuantity:
        prefill_j = params.prefill_power_w * params.prefill_duration_s
        decode_j = params.decode_power_w * params.decode_duration_s
        total_j = params.pue * (prefill_j + decode_j)
        return EnergyQuantity(
            joules=total_j,
            kind=EnergyKind.MODELLED,
            method=self.method,
            domain=self.domain,
            uncertainty_j=None,
            inputs=(
                "prefill_power_w",
                "decode_power_w",
                "prefill_duration_s",
                "decode_duration_s",
                "pue",
            ),
            notes=(
                "modelled analytical estimate (prefill/decoding split); "
                "separate cloud_server boundary, never summed with client_hardware",
                f"prefill_j={prefill_j}",
                f"decode_j={decode_j}",
                f"pue={params.pue}",
                f"version={params.version}",
            ),
        )
