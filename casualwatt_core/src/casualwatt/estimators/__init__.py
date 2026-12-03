"""Derived telemetry metrics, parametric cloud/network models, and carbon intensity."""
from __future__ import annotations

from .analytical import AnalyticalCloudEstimator, AnalyticalParams
from .carbon import OFFLINE_CARBON_TABLE, CarbonIntensity, CarbonIntensityResolver
from .derivation import (
    energy_per_correct_answer_j,
    energy_per_output_token_j,
    energy_per_total_token_j,
    kwh_per_million_tokens,
    tokens_per_joule,
)
from .ecologits import EcoloCloudEstimator
from .network import NetworkEnergyEstimator, NetworkParams

__all__ = [
    "AnalyticalCloudEstimator",
    "AnalyticalParams",
    "CarbonIntensity",
    "CarbonIntensityResolver",
    "EcoloCloudEstimator",
    "NetworkEnergyEstimator",
    "NetworkParams",
    "OFFLINE_CARBON_TABLE",
    "energy_per_correct_answer_j",
    "energy_per_output_token_j",
    "energy_per_total_token_j",
    "kwh_per_million_tokens",
    "tokens_per_joule",
]
