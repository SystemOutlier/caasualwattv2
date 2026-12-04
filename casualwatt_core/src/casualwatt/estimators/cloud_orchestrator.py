"""Unified Python Tier 1-5 Multi-Tier Cloud Energy Estimation Orchestrator.

Explicit fail-closed cascade:
  - Tier 1: Calibrated empirical lookup (verified matching hardware/model/provenance)
  - Tier 2: Analytical Roofline phase-aware & MoE-aware model (open-weight verified specs)
  - Tier 3: EcoLogits (when package installed & provider/model supported; real duration_s only)
  - Tier 4: Documented parametric model (caller-supplied SweetSpot fitted model)
  - Tier 5: Fail-closed UNAVAILABLE (never guesses, never substitutes proxies, never sums tiers)
"""
from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any, Mapping

from ..domain import EnergyKind, EnergyQuantity
from .cloud_registry import (
    EmpiricalCloudLookupEntry,
    lookup_empirical_cloud_entry,
)
from .ecologits import EcoloCloudEstimator
from .provenance import ParameterProvenance
from .roofline_analytical import RooflineCloudEstimator
from .sweetspot import SweetSpotEstimator

__all__ = [
    "CloudEnergyOrchestrator",
    "CloudEstimationRequest",
    "CloudEstimationResult",
    "TierAuditEntry",
]


@dataclass(frozen=True, slots=True)
class CloudEstimationRequest:
    """Normalized request payload for unified cloud inference energy estimation."""

    provider: str
    model_name: str
    prompt_tokens: int
    completion_tokens: int
    duration_s: float | None = None
    gpu_id: str | None = None
    batch_size: int = 1
    tp_override: int | None = None
    dtype_bytes_override: float | None = None
    pue_override: float | None = None
    electricity_mix_zone: str | None = "WOR"


@dataclass(frozen=True, slots=True)
class TierAuditEntry:
    tier: str
    selected: bool
    reason: str


@dataclass(frozen=True, slots=True)
class CloudEstimationResult:
    """Unified cloud estimation output strictly preserving status, IT+PUE, range, and provenance."""

    status: str  # QUALIFIED | UNAVAILABLE
    tier: str  # tier_1_calibrated_empirical | tier_2_roofline_analytical | tier_3_ecologits | tier_4_parametric_documented | tier_5_unavailable
    method: str
    kind: str  # modelled
    domain: str  # cloud_server
    provider: str
    model_name: str
    total_energy_j: float | None
    it_energy_j: float | None
    pue: float | None
    pue_overhead_j: float | None
    prefill_energy_j: float | None
    decode_energy_j: float | None
    range_min_j: float | None
    range_max_j: float | None
    uncertainty_j: float | None
    uncertainty_semantics: str
    qualified_for_gum: bool
    unavailable_reason: str | None
    provenance: tuple[ParameterProvenance, ...]
    tier_audit_trail: tuple[TierAuditEntry, ...]
    energy: EnergyQuantity | None

    def to_dict(self) -> dict[str, Any]:
        return {
            "status": self.status,
            "tier": self.tier,
            "method": self.method,
            "kind": self.kind,
            "domain": self.domain,
            "provider": self.provider,
            "model_name": self.model_name,
            "total_energy_j": self.total_energy_j,
            "it_energy_j": self.it_energy_j,
            "pue": self.pue,
            "pue_overhead_j": self.pue_overhead_j,
            "prefill_energy_j": self.prefill_energy_j,
            "decode_energy_j": self.decode_energy_j,
            "range_min_j": self.range_min_j,
            "range_max_j": self.range_max_j,
            "uncertainty_j": self.uncertainty_j,
            "uncertainty_semantics": self.uncertainty_semantics,
            "qualified_for_gum": self.qualified_for_gum,
            "unavailable_reason": self.unavailable_reason,
            "provenance": [asdict(p) for p in self.provenance],
            "provenance_summary": (
                "; ".join(f"{p.parameter_set_id} ({p.source_type})" for p in self.provenance)
                if self.provenance
                else None
            ),
            "tier_audit_trail": [asdict(t) for t in self.tier_audit_trail],
        }


class CloudEnergyOrchestrator:
    """Explicit Tier 1 -> Tier 2 -> Tier 3 -> Tier 4 -> Tier 5 fail-closed cloud estimator."""

    def __init__(
        self,
        *,
        empirical_entries: Mapping[tuple[str, str, str], EmpiricalCloudLookupEntry] | None = None,
        roofline_estimator: RooflineCloudEstimator | None = None,
        ecologits_estimator: EcoloCloudEstimator | None = None,
        parametric_sweetspot_estimators: Mapping[str, SweetSpotEstimator] | None = None,
    ) -> None:
        self._empirical_entries = empirical_entries
        self._roofline = roofline_estimator or RooflineCloudEstimator()
        self._ecologits = ecologits_estimator or EcoloCloudEstimator()
        self._sweetspot_map = parametric_sweetspot_estimators or {}

    def estimate(self, req: CloudEstimationRequest) -> CloudEstimationResult:
        audit: list[TierAuditEntry] = []

        # Tier 1: Calibrated empirical lookup (never guesses unverified leaderboard entries)
        lookup = lookup_empirical_cloud_entry(
            provider=req.provider,
            model_name=req.model_name,
            gpu_id=req.gpu_id,
            custom_entries=self._empirical_entries,
        )
        if lookup is not None:
            it_j = (
                float(req.prompt_tokens) * lookup.it_energy_per_prompt_token_j
                + float(req.completion_tokens) * lookup.it_energy_per_output_token_j
            )
            if it_j > 0.0:
                pue = float(req.pue_override) if req.pue_override is not None else lookup.pue
                total_j = it_j * pue
                pue_ov = total_j - it_j
                semi = total_j * lookup.range_rel_half_width if lookup.range_rel_half_width > 0.0 else None
                r_min = total_j - semi if semi is not None else None
                r_max = total_j + semi if semi is not None else None
                u_sem = "modelled_range_interval_semi_width" if semi is not None else "unavailable"
                audit.append(TierAuditEntry("tier_1_calibrated_empirical", True, f"matched:{lookup.entry_id}"))
                qty = EnergyQuantity(
                    joules=total_j,
                    kind=EnergyKind.MODELLED,
                    method=f"tier1-empirical:{lookup.entry_id}",
                    domain="cloud_server",
                    uncertainty_j=semi,
                    conservative_bound_j=semi,
                    uncertainty_semantics=u_sem,
                    qualified_for_gum=False,
                    inputs=("prompt_tokens", "completion_tokens", "empirical_lookup", "pue"),
                    notes=(
                        f"tier=tier_1_calibrated_empirical",
                        f"entry_id={lookup.entry_id}",
                        f"it_energy_j={it_j:.6f}",
                        f"pue={pue:.4f}",
                    ),
                )
                return CloudEstimationResult(
                    status="QUALIFIED",
                    tier="tier_1_calibrated_empirical",
                    method=qty.method,
                    kind="modelled",
                    domain="cloud_server",
                    provider=req.provider,
                    model_name=req.model_name,
                    total_energy_j=total_j,
                    it_energy_j=it_j,
                    pue=pue,
                    pue_overhead_j=pue_ov,
                    prefill_energy_j=float(req.prompt_tokens) * lookup.it_energy_per_prompt_token_j * pue,
                    decode_energy_j=float(req.completion_tokens) * lookup.it_energy_per_output_token_j * pue,
                    range_min_j=r_min,
                    range_max_j=r_max,
                    uncertainty_j=semi,
                    uncertainty_semantics=u_sem,
                    qualified_for_gum=False,
                    unavailable_reason=None,
                    provenance=(lookup.provenance,),
                    tier_audit_trail=tuple(audit),
                    energy=qty,
                )
        audit.append(
            TierAuditEntry(
                "tier_1_calibrated_empirical",
                False,
                "no_verified_matching_calibrated_lookup",
            )
        )

        # Tier 2: Analytical Roofline phase-aware & MoE-aware
        roof = self._roofline.estimate_detailed(
            model_name=req.model_name,
            prompt_tokens=req.prompt_tokens,
            completion_tokens=req.completion_tokens,
            gpu_id=req.gpu_id,
            batch_size=req.batch_size,
            tp_override=req.tp_override,
            dtype_bytes_override=req.dtype_bytes_override,
            pue_override=req.pue_override,
        )
        if roof.status == "ok" and roof.energy is not None and roof.total_energy_j is not None:
            audit.append(
                TierAuditEntry(
                    "tier_2_roofline_analytical",
                    True,
                    f"matched:{roof.model_id}@{roof.gpu_id}(tp={roof.tp},moe={roof.is_moe})",
                )
            )
            return CloudEstimationResult(
                status="QUALIFIED",
                tier="tier_2_roofline_analytical",
                method="roofline-phase-moe-analytical",
                kind="modelled",
                domain="cloud_server",
                provider=req.provider,
                model_name=req.model_name,
                total_energy_j=roof.total_energy_j,
                it_energy_j=roof.it_energy_j,
                pue=roof.pue,
                pue_overhead_j=roof.pue_overhead_j,
                prefill_energy_j=roof.prefill_energy_j,
                decode_energy_j=roof.decode_energy_j,
                range_min_j=roof.range_min_j,
                range_max_j=roof.range_max_j,
                uncertainty_j=roof.uncertainty_semi_width_j,
                uncertainty_semantics="modelled_range_interval_semi_width",
                qualified_for_gum=False,
                unavailable_reason=None,
                provenance=roof.provenance,
                tier_audit_trail=tuple(audit),
                energy=roof.energy,
            )
        audit.append(
            TierAuditEntry(
                "tier_2_roofline_analytical",
                False,
                roof.reason or "roofline_unavailable",
            )
        )

        # Tier 3: EcoLogits (with real measured duration_s when available, never hardcoded 1.0)
        eco = self._ecologits.estimate_detailed(
            model_name=req.model_name,
            prompt_tokens=req.prompt_tokens,
            completion_tokens=req.completion_tokens,
            duration_s=req.duration_s,
            provider=req.provider,
            electricity_mix_zone=req.electricity_mix_zone,
        )
        if eco.status == "ok" and eco.energy is not None and eco.total_energy_j is not None:
            audit.append(
                TierAuditEntry(
                    "tier_3_ecologits",
                    True,
                    f"matched:{eco.provider}/{eco.model_name}",
                )
            )
            eco_prov = ParameterProvenance(
                parameter_set_id=f"ecologits-{eco.provider}-{eco.electricity_mix_zone}",
                source_type="external_parametric_library",
                calibration_scope=f"EcoLogits llm_impacts (latency_s={eco.request_latency_used_s})",
                citation="GenAI Impact — EcoLogits llm_impacts methodology",
            )
            return CloudEstimationResult(
                status="QUALIFIED",
                tier="tier_3_ecologits",
                method=eco.energy.method,
                kind="modelled",
                domain="cloud_server",
                provider=req.provider,
                model_name=req.model_name,
                total_energy_j=eco.total_energy_j,
                it_energy_j=eco.it_energy_j,
                pue=eco.pue,
                pue_overhead_j=eco.pue_overhead_j,
                prefill_energy_j=None,
                decode_energy_j=None,
                range_min_j=eco.range_min_j,
                range_max_j=eco.range_max_j,
                uncertainty_j=eco.uncertainty_semi_width_j,
                uncertainty_semantics=eco.energy.uncertainty_semantics,
                qualified_for_gum=False,
                unavailable_reason=None,
                provenance=(eco_prov,),
                tier_audit_trail=tuple(audit),
                energy=eco.energy,
            )
        audit.append(
            TierAuditEntry(
                "tier_3_ecologits",
                False,
                eco.reason or f"ecologits_{eco.status}",
            )
        )

        # Tier 4: Caller-registered documented parametric SweetSpot curve (if provided for model_name)
        ss_est = self._sweetspot_map.get(req.model_name) or self._sweetspot_map.get(req.model_name.lower())
        if ss_est is not None and req.completion_tokens > 0:
            qty = ss_est.estimate(n_in=req.prompt_tokens, n_out=req.completion_tokens)
            if qty is not None:
                audit.append(
                    TierAuditEntry(
                        "tier_4_parametric_documented",
                        True,
                        "matched:caller_calibrated_sweetspot",
                    )
                )
                prov = ss_est.fitted_model.params.provenance or ParameterProvenance(
                    parameter_set_id="sweetspot-parametric",
                    source_type="user_calibrated",
                    calibration_scope=f"MAPE={ss_est.fitted_model.mape_percent:.2f}%",
                )
                return CloudEstimationResult(
                    status="QUALIFIED",
                    tier="tier_4_parametric_documented",
                    method=qty.method,
                    kind="modelled",
                    domain="cloud_server",
                    provider=req.provider,
                    model_name=req.model_name,
                    total_energy_j=qty.joules,
                    it_energy_j=None,
                    pue=None,
                    pue_overhead_j=None,
                    prefill_energy_j=None,
                    decode_energy_j=None,
                    range_min_j=None,
                    range_max_j=None,
                    uncertainty_j=None,
                    uncertainty_semantics="unavailable",
                    qualified_for_gum=False,
                    unavailable_reason=None,
                    provenance=(prov,),
                    tier_audit_trail=tuple(audit),
                    energy=qty,
                )
        audit.append(
            TierAuditEntry(
                "tier_4_parametric_documented",
                False,
                "no_calibrated_parametric_model_for_target",
            )
        )

        # Tier 5: Fail-closed UNAVAILABLE (never emit fabricated joules)
        reason_summary = "; ".join(f"{t.tier}:{t.reason}" for t in audit)
        audit.append(
            TierAuditEntry(
                "tier_5_unavailable",
                True,
                "fail_closed_insufficient_verified_data",
            )
        )
        return CloudEstimationResult(
            status="UNAVAILABLE",
            tier="tier_5_unavailable",
            method="unavailable_tier5_fail_closed",
            kind="modelled",
            domain="cloud_server",
            provider=req.provider,
            model_name=req.model_name,
            total_energy_j=None,
            it_energy_j=None,
            pue=None,
            pue_overhead_j=None,
            prefill_energy_j=None,
            decode_energy_j=None,
            range_min_j=None,
            range_max_j=None,
            uncertainty_j=None,
            uncertainty_semantics="unavailable",
            qualified_for_gum=False,
            unavailable_reason=reason_summary,
            provenance=(),
            tier_audit_trail=tuple(audit),
            energy=None,
        )
