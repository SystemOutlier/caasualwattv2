"""Separate network transmission energy models (domain=network, kind=modelled).

Default profile is strictly 'disabled' (not estimated / excluded from boundary — never 0.0 J).
Supports two distinct model families:
  1. volume_based: post-2020 verified literature (Carbon Trust/DIMPACT 2021 fixed & mobile,
     SWDM v4 2024 global operational blend) plus historical_legacy pre-2020 profiles
     (Aslan 2018, Baliga 2011 excl. PON) and caller-supplied custom_explicit.
  2. power_model: parametric time + bitrate model following Mytton, Lundén & Malmodin (2024),
     J. Ind. Ecol. 28(4):966-980, DOI 10.1111/jiec.13512:
       E_net = (P_b + P_u * R_Mbps) * duration_s
     always tagged 'Modello, non validato su hardware' and qualified_for_gum = False.
"""
from __future__ import annotations

from dataclasses import dataclass
from math import isfinite

from ..domain import EnergyKind, EnergyQuantity

__all__ = [
    "DEFAULT_NETWORK_PROFILE_ID",
    "NETWORK_CSV_TAIL_COLUMNS",
    "NetworkEnergyEstimator",
    "NetworkParams",
    "NetworkPowerModelBreakdown",
    "NetworkPowerModelParams",
    "NetworkProfile",
    "VERIFIED_NETWORK_PROFILES",
    "get_network_profile",
]

DEFAULT_NETWORK_PROFILE_ID = "disabled"

# Locked ordered tail block shared identically by Python, Express, and Frontend CSV exports.
NETWORK_CSV_TAIL_COLUMNS = (
    "network_profile_id",
    "network_source_doi",
    "network_model_family",
    "network_temporal_status",
    "network_baseload_energy_j",
    "network_dynamic_energy_j",
)


@dataclass(frozen=True, slots=True)
class NetworkProfile:
    """Versioned, primary-source-backed network energy intensity or power-model profile."""

    profile_id: str
    version: str
    label: str
    joules_per_byte: float | None
    original_value: str | None
    source_citation: str | None
    doi: str | None
    publication_year: int | None
    data_reference_year: str | None
    pages_or_section: str | None
    network_technology: str
    included_boundary: tuple[str, ...]
    excluded_components: tuple[str, ...]
    applicability_limits: tuple[str, ...]
    non_interchangeable_with: tuple[str, ...] = ()
    experimentally_validated: bool = False
    model_family: str = "volume_based"
    temporal_status: str = "contemporary_post_2020"
    allocation_basis: str = "attributional_average"
    technology_specific: bool = True
    usage_warning: str | None = None


VERIFIED_NETWORK_PROFILES: dict[str, NetworkProfile] = {
    "disabled": NetworkProfile(
        profile_id="disabled",
        version="network-profile-v2",
        label="Disabled (N/A — non stimata / esclusa dal perimetro)",
        joules_per_byte=None,
        original_value=None,
        source_citation=None,
        doi=None,
        publication_year=None,
        data_reference_year=None,
        pages_or_section=None,
        network_technology="none",
        included_boundary=(),
        excluded_components=("all_network_tiers",),
        applicability_limits=(
            "Represents unestimated / excluded network boundary (N/A), NEVER 0 J physical consumption.",
        ),
        non_interchangeable_with=(),
        experimentally_validated=False,
        model_family="none",
        temporal_status="default_disabled",
        allocation_basis="none",
        technology_specific=False,
        usage_warning=None,
    ),
    "carbon_trust_2021_fixed": NetworkProfile(
        profile_id="carbon_trust_2021_fixed",
        version="network-profile-v2",
        label="Carbon Trust / DIMPACT (2021) — Rete Fissa Core + Accesso (0.0065 kWh/GB)",
        joules_per_byte=0.0000234,
        original_value="0.0065 kWh/GB (decimal 1 GB = 10^9 B; Aslan regression extrapolated to 2020)",
        source_citation=(
            "The Carbon Trust & DIMPACT (June 2021). Carbon impact of video streaming. "
            "White Paper (fixed-line regression extrapolation of Aslan et al. 2018 to 2020)."
        ),
        doi=None,
        publication_year=2021,
        data_reference_year="2020",
        pages_or_section="Carbon Trust White Paper (June 2021), Network Transmission Assumptions (Fixed)",
        network_technology="Fixed-line wired broadband access + metro/core transmission (UK/EU 2020)",
        included_boundary=(
            "fixed_line_wired_access_network",
            "metro_and_core_internet_transmission",
        ),
        excluded_components=(
            "home_wifi_router_cpe_modeled_separately_at_0.025_kwh_per_gb",
            "mobile_cellular_networks",
            "data_centers",
            "end_user_devices",
        ),
        applicability_limits=(
            "Attributional average extrapolated from Aslan et al. (2018) to 2020, NOT short-term marginal per-byte energy.",
            "Excludes home Wi-Fi router / CPE (~10 W constant baseload modeled separately).",
            "Not experimentally validated on local hardware.",
        ),
        non_interchangeable_with=(
            "carbon_trust_2021_mobile",
            "swdm_v4_2024_global_network",
            "baliga_2011_public_cloud",
        ),
        experimentally_validated=False,
        model_family="volume_based",
        temporal_status="contemporary_post_2020",
        allocation_basis="attributional_average",
        technology_specific=True,
        usage_warning="Modello, non validato su hardware — allocazione media attribuzionale rete fissa (escluso router CPE).",
    ),
    "carbon_trust_2021_mobile": NetworkProfile(
        profile_id="carbon_trust_2021_mobile",
        version="network-profile-v2",
        label="Carbon Trust / DIMPACT (2021) — Rete Mobile Cellulare (0.1 kWh/GB)",
        joules_per_byte=0.00036,
        original_value="0.1 kWh/GB (decimal 1 GB = 10^9 B; mobile cellular RAN + core)",
        source_citation=(
            "The Carbon Trust & DIMPACT (June 2021), Carbon impact of video streaming, "
            "citing Pihkola, H., Hongisto, M., Apilo, O., Lasanen, M., & Vatanen, S. (2018). "
            "Evaluating the Energy Consumption of Mobile Data Transfer. Sustainability, 10(7), 2494."
        ),
        doi="10.3390/su10072494",
        publication_year=2021,
        data_reference_year="2017-2020",
        pages_or_section="Carbon Trust White Paper (2021) & Sustainability 10(7), 2494 (2018)",
        network_technology="Mobile cellular radio access network (RAN base stations) + mobile core/backhaul",
        included_boundary=(
            "mobile_cellular_ran_base_stations",
            "mobile_core_and_backhaul",
        ),
        excluded_components=(
            "fixed_broadband_networks",
            "home_wifi_router_cpe",
            "data_centers",
            "end_user_devices",
        ),
        applicability_limits=(
            "Attributional average dominated by mobile RAN base station idle power, NOT short-term marginal energy.",
            "Reflects 3G/4G/early-5G operator averages; varies strongly across cell density and 5G deployment maturity.",
            "Not experimentally validated on local hardware.",
        ),
        non_interchangeable_with=(
            "carbon_trust_2021_fixed",
            "swdm_v4_2024_global_network",
            "aslan_2018_fixed_2015",
            "baliga_2011_public_cloud",
        ),
        experimentally_validated=False,
        model_family="volume_based",
        temporal_status="contemporary_post_2020",
        allocation_basis="attributional_average",
        technology_specific=True,
        usage_warning="Modello, non validato su hardware — allocazione media attribuzionale rete mobile cellulare (RAN + core).",
    ),
    "swdm_v4_2024_global_network": NetworkProfile(
        profile_id="swdm_v4_2024_global_network",
        version="network-profile-v2",
        label="SWDM v4 (2024) — Media Globale Operativa Reti (0.059 kWh/GB, fisso+mobile)",
        joules_per_byte=0.0002124,
        original_value="0.059 kWh/GB operational networks (310 TWh / 5.29 ZB, decimal 1 GB = 10^9 B, 2022 data)",
        source_citation=(
            "Sustainable Web Design Model Version 4 (2024, The Green Web Foundation / Wholegrain Digital), "
            "synthesizing IEA (2022), ITU (2022) and Malmodin, J., Lövehagen, N., Bergmark, P., & Lundén, D. (2024). "
            "ICT sector electricity consumption and greenhouse gas emissions - 2020 outcome. "
            "Telecommunications Policy, 48(3), 102701."
        ),
        doi="10.1016/j.telpol.2023.102701",
        publication_year=2024,
        data_reference_year="2022",
        pages_or_section="SWDM v4 Methodology (2024), Operational Networks Segment (0.059 kWh/GB)",
        network_technology="Global macro blend of fixed-line broadband, Wi-Fi, and mobile cellular (3G/4G/5G) networks",
        included_boundary=(
            "global_blended_fixed_and_mobile_operational_networks",
        ),
        excluded_components=(
            "data_centers_0.055_kwh_per_gb",
            "end_user_devices_0.080_kwh_per_gb",
            "network_embodied_energy_0.013_kwh_per_gb",
        ),
        applicability_limits=(
            "GLOBAL MACRO BLEND (fixed + Wi-Fi + mobile): CANNOT be used to isolate fixed fiber vs mobile 4G/5G.",
            "Top-down attributional average (310 TWh / 5.29 ZB), NOT short-term marginal per-byte energy.",
            "Not experimentally validated on local hardware.",
        ),
        non_interchangeable_with=(
            "carbon_trust_2021_fixed",
            "carbon_trust_2021_mobile",
            "aslan_2018_fixed_2015",
            "baliga_2011_public_cloud",
        ),
        experimentally_validated=False,
        model_family="volume_based",
        temporal_status="contemporary_post_2020",
        allocation_basis="attributional_average",
        technology_specific=False,
        usage_warning=(
            "Media globale mista (fisso + Wi-Fi + mobile): NON utilizzabile per isolare fibra o rete mobile; "
            "per tecnologie specifiche usare Carbon Trust Fisso/Mobile o Power Model 2024."
        ),
    ),
    "mytton_2024_power_model": NetworkProfile(
        profile_id="mytton_2024_power_model",
        version="network-power-model-v1",
        label="Mytton, Lundén & Malmodin (2024) — Power Model Time-Based [E=(Pb+Pu*R)*dt]",
        joules_per_byte=None,
        original_value="E_net = (P_b [W] + P_u [W/Mbps] * R [Mbps]) * duration [s] (explicit caller parameters)",
        source_citation=(
            "Mytton, D., Lundén, D., & Malmodin, J. (2024). "
            "Network energy use not directly proportional to data volume: "
            "The power model approach for more reliable network energy consumption calculations. "
            "Journal of Industrial Ecology, 28(4), 966-980."
        ),
        doi="10.1111/jiec.13512",
        publication_year=2024,
        data_reference_year="2020-2024",
        pages_or_section="Vol. 28, Issue 4, pp. 966-980",
        network_technology="Parametric power-based model (fixed broadband, CPE, or mobile — boundary declared by user)",
        included_boundary=(
            "user_declared_baseload_power_allocation_w",
            "user_declared_dynamic_throughput_slope_w_per_mbps",
        ),
        excluded_components=(
            "unmeasured_hardware_sensors",
            "unverified_universal_watt_presets",
        ),
        applicability_limits=(
            "Modello, non validato su hardware (qualified_for_gum = False).",
            "Requires explicit caller-supplied P_b (W) and P_u (W/Mbps) with declared access/CPE boundary.",
            "Decouples static baseload energy (P_b * dt) from traffic-dependent dynamic energy (P_u * 8*B / 1e6).",
        ),
        non_interchangeable_with=(
            "carbon_trust_2021_fixed",
            "carbon_trust_2021_mobile",
            "swdm_v4_2024_global_network",
            "aslan_2018_fixed_2015",
            "baliga_2011_public_cloud",
        ),
        experimentally_validated=False,
        model_family="power_model",
        temporal_status="parametric_2024",
        allocation_basis="power_time_model",
        technology_specific=True,
        usage_warning="Modello, non validato su hardware (qualified_for_gum = false): stima parametrica da P_b, P_u e durata.",
    ),
    "aslan_2018_fixed_2015": NetworkProfile(
        profile_id="aslan_2018_fixed_2015",
        version="network-profile-v1",
        label="[Legacy 2015] Aslan et al. (2018) — Fixed-Line Core + Access (0.06 kWh/GB)",
        joules_per_byte=0.000216,
        original_value="0.06 kWh/GB (decimal 1 GB = 10^9 B; 2015 representative value)",
        source_citation=(
            "Aslan, J., Mayers, K., Koomey, J. G., & France, C. (2018). "
            "Electricity Intensity of Internet Data Transmission: Untangling the Estimates. "
            "Journal of Industrial Ecology, 22(4), 785-798."
        ),
        doi="10.1111/jiec.12630",
        publication_year=2018,
        data_reference_year="2015",
        pages_or_section="Vol. 22, Issue 4, pp. 785-798",
        network_technology="Fixed-line Internet access + metro/core transmission (developed countries, 2015)",
        included_boundary=(
            "fixed_line_access_network",
            "metro_and_core_internet_transmission",
        ),
        excluded_components=(
            "end_user_devices",
            "data_centers",
            "mobile_cellular_radio_access",
        ),
        applicability_limits=(
            "HISTORICAL LEGACY (2015 snapshot); fixed-line intensity historically halved roughly every 2 years (2000-2015).",
            "Not experimentally validated on contemporary post-2020 fiber networks.",
            "Boundary includes fixed-line access and is NOT interchangeable with Baliga et al. (2011).",
        ),
        non_interchangeable_with=("baliga_2011_public_cloud", "carbon_trust_2021_mobile"),
        experimentally_validated=False,
        model_family="volume_based",
        temporal_status="historical_legacy",
        allocation_basis="attributional_average",
        technology_specific=True,
        usage_warning="Profilo storico pre-2020 (historical_legacy, dati 2015): non usare come stima contemporanea.",
    ),
    "baliga_2011_public_cloud": NetworkProfile(
        profile_id="baliga_2011_public_cloud",
        version="network-profile-v1",
        label="[Legacy 2011] Baliga et al. (2011) — Public Cloud Transport & Switching (2.7 uJ/bit, excl. PON)",
        joules_per_byte=0.0000216,
        original_value="2.7 uJ/bit (public cloud transport & switching model; 21.6 uJ/byte, ~0.006 kWh/GB decimal)",
        source_citation=(
            "Baliga, J., Ayre, R. W. A., Hinton, K., & Tucker, R. S. (2011). "
            "Green Cloud Computing: Balancing Energy in Processing, Storage, and Transport. "
            "Proceedings of the IEEE, 99(1), 149-167."
        ),
        doi="10.1109/JPROC.2010.2060451",
        publication_year=2011,
        data_reference_year="2010-2011",
        pages_or_section="Vol. 99, Issue 1, pp. 149-167 (Public Cloud Transport & Switching section)",
        network_technology="Public-cloud Internet transport & switching (edge/core routers, switches, optical links)",
        included_boundary=(
            "public_cloud_transport_links",
            "edge_and_core_routing_and_switching",
        ),
        excluded_components=(
            "pon_access_network_explicitly_excluded_as_traffic_independent",
            "client_pc_hardware",
            "datacenter_compute_and_storage",
        ),
        applicability_limits=(
            "HISTORICAL LEGACY (2010-2011 analytical equipment model); PON access network is explicitly excluded as traffic-independent.",
            "Not experimentally validated on modern networks.",
            "Boundary excludes access network and is NOT interchangeable with Aslan et al. (2018).",
        ),
        non_interchangeable_with=("aslan_2018_fixed_2015", "carbon_trust_2021_fixed", "carbon_trust_2021_mobile"),
        experimentally_validated=False,
        model_family="volume_based",
        temporal_status="historical_legacy",
        allocation_basis="attributional_average",
        technology_specific=True,
        usage_warning="Profilo storico pre-2020 (historical_legacy, modello 2010-2011, esclusa PON): non usare come stima contemporanea.",
    ),
}


def get_network_profile(profile_id: str) -> NetworkProfile:
    if profile_id not in VERIFIED_NETWORK_PROFILES:
        raise ValueError(
            f"unknown network profile '{profile_id}'; valid profiles: {sorted(VERIFIED_NETWORK_PROFILES)}"
        )
    return VERIFIED_NETWORK_PROFILES[profile_id]


@dataclass(frozen=True, slots=True)
class NetworkParams:
    """Caller-supplied volume-based network parameters (no unverified hardcoded constant)."""

    bytes_transferred: int
    joules_per_byte: float
    version: str = "network-v1"
    profile_id: str = "custom_explicit"
    source_citation: str | None = None
    doi: str | None = None
    scope_note: str | None = None
    temporal_status: str = "user_supplied"
    model_family: str = "volume_based"

    def __post_init__(self) -> None:
        if self.bytes_transferred < 0:
            raise ValueError("bytes_transferred must be non-negative")
        if not isfinite(float(self.joules_per_byte)) or self.joules_per_byte < 0:
            raise ValueError("joules_per_byte must be finite and non-negative")
        if not self.version.strip():
            raise ValueError("version is required")


@dataclass(frozen=True, slots=True)
class NetworkPowerModelParams:
    """Explicit parameters for Mytton, Lundén & Malmodin (2024) power model: E = (Pb + Pu * R_Mbps) * dt."""

    bytes_transferred: int
    duration_s: float
    baseload_power_w: float
    dynamic_w_per_mbps: float = 0.0
    scope_note: str | None = None
    source_citation: str = (
        "Mytton, D., Lundén, D., & Malmodin, J. (2024). "
        "Network energy use not directly proportional to data volume: "
        "The power model approach for more reliable network energy consumption calculations. "
        "Journal of Industrial Ecology, 28(4), 966-980."
    )
    doi: str = "10.1111/jiec.13512"
    version: str = "network-power-model-v1"

    def __post_init__(self) -> None:
        if self.bytes_transferred < 0:
            raise ValueError("bytes_transferred must be non-negative")
        if not isfinite(float(self.duration_s)) or float(self.duration_s) <= 0.0:
            raise ValueError("duration_s must be finite and strictly positive")
        if not isfinite(float(self.baseload_power_w)) or float(self.baseload_power_w) < 0.0:
            raise ValueError("baseload_power_w must be finite and non-negative")
        if not isfinite(float(self.dynamic_w_per_mbps)) or float(self.dynamic_w_per_mbps) < 0.0:
            raise ValueError("dynamic_w_per_mbps must be finite and non-negative")
        if not self.version.strip():
            raise ValueError("version is required")


@dataclass(frozen=True, slots=True)
class NetworkPowerModelBreakdown:
    """Explicit decomposition of time-proportional baseload vs traffic-proportional dynamic energy."""

    total_energy_j: float
    baseload_energy_j: float
    dynamic_energy_j: float
    effective_bitrate_mbps: float
    baseload_power_w: float
    dynamic_w_per_mbps: float
    duration_s: float
    profile_id: str = "mytton_2024_power_model"
    model_family: str = "power_model"
    temporal_status: str = "parametric_2024"
    doi: str = "10.1111/jiec.13512"
    qualified_for_gum: bool = False
    experimentally_validated: bool = False
    model_label: str = "Modello, non validato su hardware"

    def as_dict(self) -> dict[str, object]:
        return {
            "total_energy_j": self.total_energy_j,
            "baseload_energy_j": self.baseload_energy_j,
            "dynamic_energy_j": self.dynamic_energy_j,
            "effective_bitrate_mbps": self.effective_bitrate_mbps,
            "baseload_power_w": self.baseload_power_w,
            "dynamic_w_per_mbps": self.dynamic_w_per_mbps,
            "duration_s": self.duration_s,
            "profile_id": self.profile_id,
            "model_family": self.model_family,
            "temporal_status": self.temporal_status,
            "doi": self.doi,
            "qualified_for_gum": self.qualified_for_gum,
            "experimentally_validated": self.experimentally_validated,
            "model_label": self.model_label,
        }


class NetworkEnergyEstimator:
    method = "network-modelled"
    domain = "network"

    def estimate(self, params: NetworkParams) -> EnergyQuantity:
        total_j = float(params.bytes_transferred) * float(params.joules_per_byte)
        notes = [
            "modelled network estimate; separate boundary from cloud_server and client_hardware",
            "Modello, non validato su hardware",
            "not_experimentally_validated_on_local_hardware",
            f"profile_id={params.profile_id}",
            f"model_family={params.model_family}",
            f"temporal_status={params.temporal_status}",
            f"version={params.version}",
            f"joules_per_byte={params.joules_per_byte}",
        ]
        if params.source_citation:
            notes.append(f"source={params.source_citation}")
        else:
            notes.append("coefficient provenance is caller-supplied")
        if params.doi:
            notes.append(f"doi={params.doi}")
        if params.scope_note:
            notes.append(f"scope={params.scope_note}")
        return EnergyQuantity(
            joules=total_j,
            kind=EnergyKind.MODELLED,
            method=self.method,
            domain=self.domain,
            uncertainty_j=None,
            inputs=("bytes_transferred", "joules_per_byte"),
            notes=tuple(notes),
            uncertainty_semantics="unavailable",
            coverage_factor_k=None,
            qualified_for_gum=False,
        )

    def estimate_power_model_detailed(
        self, params: NetworkPowerModelParams
    ) -> tuple[EnergyQuantity, NetworkPowerModelBreakdown]:
        """Evaluate Mytton, Lundén & Malmodin (2024) power model: E = (P_b + P_u * R_Mbps) * dt."""
        duration_s = float(params.duration_s)
        baseload_w = float(params.baseload_power_w)
        dynamic_w_per_mbps = float(params.dynamic_w_per_mbps)
        effective_bitrate_mbps = (float(params.bytes_transferred) * 8.0) / (duration_s * 1_000_000.0)
        baseload_energy_j = round(baseload_w * duration_s, 6)
        dynamic_energy_j = round(dynamic_w_per_mbps * effective_bitrate_mbps * duration_s, 6)
        total_energy_j = round(baseload_energy_j + dynamic_energy_j, 6)

        breakdown = NetworkPowerModelBreakdown(
            total_energy_j=total_energy_j,
            baseload_energy_j=baseload_energy_j,
            dynamic_energy_j=dynamic_energy_j,
            effective_bitrate_mbps=round(effective_bitrate_mbps, 6),
            baseload_power_w=baseload_w,
            dynamic_w_per_mbps=dynamic_w_per_mbps,
            duration_s=duration_s,
            doi=params.doi,
        )
        notes = [
            "Modello, non validato su hardware",
            "not_experimentally_validated_on_local_hardware",
            "profile_id=mytton_2024_power_model",
            "model_family=power_model",
            "temporal_status=parametric_2024",
            f"version={params.version}",
            f"baseload_power_w={baseload_w}",
            f"dynamic_w_per_mbps={dynamic_w_per_mbps}",
            f"effective_bitrate_mbps={breakdown.effective_bitrate_mbps}",
            f"baseload_energy_j={baseload_energy_j}",
            f"dynamic_energy_j={dynamic_energy_j}",
            f"source={params.source_citation}",
            f"doi={params.doi}",
        ]
        if params.scope_note:
            notes.append(f"scope={params.scope_note}")
        qty = EnergyQuantity(
            joules=total_energy_j,
            kind=EnergyKind.MODELLED,
            method="network-power-model:mytton_2024_power_model",
            domain=self.domain,
            uncertainty_j=None,
            inputs=("bytes_transferred", "duration_s", "baseload_power_w", "dynamic_w_per_mbps"),
            notes=tuple(notes),
            uncertainty_semantics="unavailable",
            coverage_factor_k=None,
            qualified_for_gum=False,
        )
        return qty, breakdown

    def estimate_power_model(self, params: NetworkPowerModelParams) -> EnergyQuantity:
        qty, _ = self.estimate_power_model_detailed(params)
        return qty

    def estimate_with_profile(
        self,
        bytes_transferred: int,
        *,
        profile_id: str = DEFAULT_NETWORK_PROFILE_ID,
        custom_params: NetworkParams | None = None,
        power_params: NetworkPowerModelParams | None = None,
    ) -> EnergyQuantity | None:
        """Estimate network energy using an explicit profile.

        Returns None when profile_id == 'disabled' (representing unestimated/excluded,
        never 0.0 J physical consumption).
        """
        if profile_id == "disabled":
            return None
        if profile_id == "custom_explicit":
            if custom_params is None:
                raise ValueError("custom_params is required when profile_id == 'custom_explicit'")
            return self.estimate(custom_params)
        if profile_id == "mytton_2024_power_model":
            if power_params is None:
                raise ValueError("power_params is required when profile_id == 'mytton_2024_power_model'")
            return self.estimate_power_model(power_params)
        profile = get_network_profile(profile_id)
        if profile.joules_per_byte is None:
            return None
        return self.estimate(
            NetworkParams(
                bytes_transferred=bytes_transferred,
                joules_per_byte=profile.joules_per_byte,
                version=profile.version,
                profile_id=profile.profile_id,
                source_citation=profile.source_citation,
                doi=profile.doi,
                temporal_status=profile.temporal_status,
                model_family=profile.model_family,
                scope_note=(
                    f"included={','.join(profile.included_boundary)};"
                    f"excluded={','.join(profile.excluded_components)}"
                ),
            )
        )
