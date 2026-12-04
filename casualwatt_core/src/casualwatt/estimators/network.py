"""Separate network transmission energy model (domain=network, kind=modelled).

Default profile is strictly 'disabled' (not estimated / excluded from boundary — never 0.0 J).
Literature profiles include full bibliographic provenance (DOI, publication year, data reference
year, pages/section, included/excluded system boundaries, and non-interchangeability notes).
"""
from __future__ import annotations

from dataclasses import dataclass
from math import isfinite

from ..domain import EnergyKind, EnergyQuantity

__all__ = [
    "DEFAULT_NETWORK_PROFILE_ID",
    "NetworkEnergyEstimator",
    "NetworkParams",
    "NetworkProfile",
    "VERIFIED_NETWORK_PROFILES",
    "get_network_profile",
]

DEFAULT_NETWORK_PROFILE_ID = "disabled"


@dataclass(frozen=True, slots=True)
class NetworkProfile:
    """Versioned, primary-source-backed network energy intensity profile."""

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


VERIFIED_NETWORK_PROFILES: dict[str, NetworkProfile] = {
    "disabled": NetworkProfile(
        profile_id="disabled",
        version="network-profile-v1",
        label="Disabled (Not Estimated / Excluded from Boundary)",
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
            "Represents unestimated / excluded network boundary, NEVER zero physical consumption.",
        ),
        non_interchangeable_with=(),
        experimentally_validated=False,
    ),
    "aslan_2018_fixed_2015": NetworkProfile(
        profile_id="aslan_2018_fixed_2015",
        version="network-profile-v1",
        label="Aslan et al. (2018) — 2015 Fixed-Line Core + Access (0.06 kWh/GB)",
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
        network_technology="Fixed-line Internet access + metro/core transmission (developed countries)",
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
            "Historical 2015 snapshot; fixed-line intensity historically halved roughly every 2 years (2000-2015).",
            "Not experimentally validated on contemporary post-2020 fiber networks.",
            "Boundary includes fixed-line access and is NOT interchangeable with Baliga et al. (2011).",
        ),
        non_interchangeable_with=("baliga_2011_public_cloud",),
        experimentally_validated=False,
    ),
    "baliga_2011_public_cloud": NetworkProfile(
        profile_id="baliga_2011_public_cloud",
        version="network-profile-v1",
        label="Baliga et al. (2011) — Public Cloud Transport & Switching (2.7 uJ/bit, excl. PON)",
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
            "Analytical 2010-2011 equipment model; PON access network is described but explicitly excluded from per-bit calculations as traffic-independent.",
            "Not experimentally validated on modern networks.",
            "Boundary excludes access network and is NOT interchangeable with Aslan et al. (2018).",
        ),
        non_interchangeable_with=("aslan_2018_fixed_2015",),
        experimentally_validated=False,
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
    """Caller-supplied network parameters (no unverified hardcoded constant)."""

    bytes_transferred: int
    joules_per_byte: float
    version: str = "network-v1"
    profile_id: str = "custom_explicit"
    source_citation: str | None = None
    doi: str | None = None
    scope_note: str | None = None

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
        notes = [
            "modelled network estimate; separate boundary from cloud_server and client_hardware",
            "not_experimentally_validated_on_local_hardware",
            f"profile_id={params.profile_id}",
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
            qualified_for_gum=False,
        )

    def estimate_with_profile(
        self,
        bytes_transferred: int,
        *,
        profile_id: str = DEFAULT_NETWORK_PROFILE_ID,
        custom_params: NetworkParams | None = None,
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
                scope_note=(
                    f"included={','.join(profile.included_boundary)};"
                    f"excluded={','.join(profile.excluded_components)}"
                ),
            )
        )
