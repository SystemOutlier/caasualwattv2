"""Derived telemetry metrics, parametric cloud/network models, and carbon intensity."""
from __future__ import annotations

from .analytical import AnalyticalCloudEstimator, AnalyticalParams
from .carbon import OFFLINE_CARBON_TABLE, CarbonIntensity, CarbonIntensityResolver
from .derivation import (
    energy_delay_product_j_s,
    energy_delay_squared_product_j_s2,
    energy_per_correct_answer_j,
    energy_per_output_token_correct_responses_j,
    energy_per_output_token_j,
    energy_per_total_token_j,
    kwh_per_million_tokens,
    tokens_per_joule,
)
from .ecologits import EcoloCloudEstimator
from .network import (
    DEFAULT_NETWORK_PROFILE_ID,
    NetworkEnergyEstimator,
    NetworkParams,
    NetworkProfile,
    VERIFIED_NETWORK_PROFILES,
    get_network_profile,
)

__all__ = [
    "AnalyticalCloudEstimator",
    "AnalyticalParams",
    "CarbonIntensity",
    "CarbonIntensityResolver",
    "DEFAULT_NETWORK_PROFILE_ID",
    "EcoloCloudEstimator",
    "NetworkEnergyEstimator",
    "NetworkParams",
    "NetworkProfile",
    "OFFLINE_CARBON_TABLE",
    "VERIFIED_NETWORK_PROFILES",
    "energy_delay_product_j_s",
    "energy_delay_squared_product_j_s2",
    "energy_per_correct_answer_j",
    "energy_per_output_token_correct_responses_j",
    "energy_per_output_token_j",
    "energy_per_total_token_j",
    "get_network_profile",
    "kwh_per_million_tokens",
    "tokens_per_joule",
]
