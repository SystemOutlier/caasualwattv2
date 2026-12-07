"""Unified Python Tier 1-5 Multi-Tier Cloud Energy Estimation Orchestrator.

Explicit fail-closed cascade with uniform input & output physical validation:
  - Input Gate: Rejects non-finite, boolean, negative, zero-token, or physically
    impossible parameters across ALL tiers before any model executes.
  - Tier 1: Calibrated empirical lookup (verified matching hardware/model/provenance)
  - Tier 2: Analytical Roofline phase-aware & MoE-aware model (open-weight verified specs)
  - Tier 3: EcoLogits (when package installed & provider/model supported; real duration_s only)
  - Tier 4: Documented parametric model (caller-supplied SweetSpot fitted model)
  - Tier 5: Fail-closed UNAVAILABLE (never guesses, never substitutes proxies, never sums tiers)

Strictly separates metrological qualification status (``QUALIFIED`` vs ``UNAVAILABLE``)
from epistemic estimation nature (``empirical_lookup_model``, ``analytical_roofline_model``,
``external_parametric_model``, ``caller_parametric_model``, ``unavailable``).
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, replace
import math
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


def _is_valid_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_valid_real(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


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
    quantization: str | None = None
    batch_policy: str | None = None
    calibration_scope: str | None = None


@dataclass(frozen=True, slots=True)
class TierAuditEntry:
    tier: str
    selected: bool
    reason: str


@dataclass(frozen=True, slots=True)
class CloudEstimationResult:
    """Unified cloud estimation output strictly separating qualification from modelled nature."""

    status: str  # QUALIFIED | UNAVAILABLE (metrological qualification verdict)
    tier: str  # tier_1_calibrated_empirical | tier_2_roofline_analytical | tier_3_ecologits | tier_4_parametric_documented | tier_5_unavailable
    method: str
    kind: str  # modelled (Tiers 1-4) | unavailable (Tier 5)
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
    qualification_status: str = "UNAVAILABLE"  # QUALIFIED | UNAVAILABLE
    qualification_reason: str = ""
    estimation_nature: str = "unavailable"  # empirical_lookup_model | analytical_roofline_model | external_parametric_model | caller_parametric_model | unavailable
    is_direct_measurement: bool = False
    scenario_envelope_semi_width_j: float | None = None
    undocumented_parameters: tuple[str, ...] = ()

    def to_dict(self) -> dict[str, Any]:
        return {
            "status": self.status,
            "qualification_status": self.qualification_status,
            "qualification_reason": self.qualification_reason,
            "estimation_nature": self.estimation_nature,
            "is_direct_measurement": self.is_direct_measurement,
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
            "scenario_envelope_semi_width_j": self.scenario_envelope_semi_width_j,
            "uncertainty_semantics": self.uncertainty_semantics,
            "qualified_for_gum": self.qualified_for_gum,
            "unavailable_reason": self.unavailable_reason,
            "undocumented_parameters": list(self.undocumented_parameters),
            "provenance": [asdict(p) for p in self.provenance],
            "provenance_summary": (
                "; ".join(f"{p.parameter_set_id} ({p.source_type})" for p in self.provenance)
                if self.provenance
                else None
            ),
            "tier_audit_trail": [asdict(t) for t in self.tier_audit_trail],
        }


def _validate_request(req: CloudEstimationRequest) -> tuple[str, ...]:
    """Centralized physical & numerical input validation applied uniformly to all Tiers."""
    errors: list[str] = []

    if not isinstance(req.provider, str) or not req.provider.strip():
        errors.append("provider_must_be_non_empty_string")
    if not isinstance(req.model_name, str) or not req.model_name.strip():
        errors.append("model_name_must_be_non_empty_string")

    prompt_ok = _is_valid_int(req.prompt_tokens) and req.prompt_tokens >= 0
    if not prompt_ok:
        errors.append("prompt_tokens_must_be_non_negative_integer")

    completion_ok = _is_valid_int(req.completion_tokens) and req.completion_tokens >= 0
    if not completion_ok:
        errors.append("completion_tokens_must_be_non_negative_integer")

    if prompt_ok and completion_ok and (req.prompt_tokens + req.completion_tokens) <= 0:
        errors.append("total_tokens_must_be_strictly_positive")

    if not _is_valid_int(req.batch_size) or req.batch_size < 1:
        errors.append("batch_size_must_be_positive_integer")

    if req.duration_s is not None:
        if not _is_valid_real(req.duration_s) or float(req.duration_s) <= 0.0:
            errors.append("duration_s_must_be_finite_and_strictly_positive")

    if req.tp_override is not None:
        if not _is_valid_int(req.tp_override) or req.tp_override < 1:
            errors.append("tp_override_must_be_positive_integer")

    if req.dtype_bytes_override is not None:
        if (
            not _is_valid_real(req.dtype_bytes_override)
            or float(req.dtype_bytes_override) <= 0.0
            or float(req.dtype_bytes_override) > 16.0
        ):
            errors.append("dtype_bytes_override_must_be_finite_in_(0,16]")

    if req.pue_override is not None:
        if not _is_valid_real(req.pue_override) or float(req.pue_override) < 1.0:
            errors.append("pue_override_must_be_finite_and_ge_1.0")

    if req.gpu_id is not None and (not isinstance(req.gpu_id, str) or not req.gpu_id.strip()):
        errors.append("gpu_id_must_be_non_empty_string_when_provided")

    if req.electricity_mix_zone is not None and (
        not isinstance(req.electricity_mix_zone, str) or not req.electricity_mix_zone.strip()
    ):
        errors.append("electricity_mix_zone_must_be_non_empty_string_when_provided")

    return tuple(errors)


def _is_physically_valid_output(
    *,
    total_energy_j: float | None,
    it_energy_j: float | None = None,
    pue: float | None = None,
    pue_overhead_j: float | None = None,
    prefill_energy_j: float | None = None,
    decode_energy_j: float | None = None,
    range_min_j: float | None = None,
    range_max_j: float | None = None,
    uncertainty_j: float | None = None,
    rel_tol: float = 1e-4,
    abs_tol: float = 1e-6,
) -> tuple[bool, str | None]:
    """Post-estimation physical sanity guard rejecting non-finite, negative, or inconsistent outputs.

    In addition to sign/finiteness/ordering guards, explicitly verifies energy conservation
    identities (within combined relative/absolute numerical tolerance):
      - E_total == E_IT * PUE                  (when both it_energy_j and pue are present)
      - E_PUE   == E_total - E_IT              (when both it_energy_j and pue_overhead_j are present)
      - E_PUE   == E_total * (1 - 1 / PUE)     (when pue and pue_overhead_j are present without it_energy_j)
      - E_prefill + E_decode == E_total        (when both phase energies are present; phase energies include PUE)
    """
    if total_energy_j is None or not _is_valid_real(total_energy_j) or float(total_energy_j) <= 0.0:
        return False, "total_energy_j_non_finite_or_non_positive"
    tot = float(total_energy_j)
    bound_tol = max(abs_tol, rel_tol * tot)

    it_val: float | None = None
    if it_energy_j is not None:
        if not _is_valid_real(it_energy_j) or float(it_energy_j) <= 0.0:
            return False, "it_energy_j_non_finite_or_non_positive"
        it_val = float(it_energy_j)
        if it_val > tot + bound_tol:
            return False, "it_energy_j_exceeds_total_energy_j"

    pue_val: float | None = None
    if pue is not None:
        if not _is_valid_real(pue) or float(pue) < 1.0:
            return False, "pue_non_finite_or_below_1.0"
        pue_val = float(pue)

    pue_ov_val: float | None = None
    if pue_overhead_j is not None:
        if not _is_valid_real(pue_overhead_j) or float(pue_overhead_j) < -abs_tol:
            return False, "pue_overhead_j_non_finite_or_negative"
        pue_ov_val = float(pue_overhead_j)
        if pue_ov_val > tot + bound_tol:
            return False, "pue_overhead_j_exceeds_total_energy_j"

    prefill_val: float | None = None
    if prefill_energy_j is not None:
        if not _is_valid_real(prefill_energy_j) or float(prefill_energy_j) < 0.0:
            return False, "prefill_energy_j_non_finite_or_negative"
        prefill_val = float(prefill_energy_j)
        if prefill_val > tot + bound_tol:
            return False, "prefill_energy_j_exceeds_total_energy_j"

    decode_val: float | None = None
    if decode_energy_j is not None:
        if not _is_valid_real(decode_energy_j) or float(decode_energy_j) < 0.0:
            return False, "decode_energy_j_non_finite_or_negative"
        decode_val = float(decode_energy_j)
        if decode_val > tot + bound_tol:
            return False, "decode_energy_j_exceeds_total_energy_j"

    # Physical energy conservation identities
    if it_val is not None and pue_val is not None:
        if not math.isclose(tot, it_val * pue_val, rel_tol=rel_tol, abs_tol=abs_tol):
            return False, "total_energy_j_inconsistent_with_it_energy_times_pue"

    if it_val is not None and pue_ov_val is not None:
        if not math.isclose(pue_ov_val, tot - it_val, rel_tol=rel_tol, abs_tol=abs_tol):
            return False, "pue_overhead_j_inconsistent_with_total_minus_it_energy"
    elif pue_val is not None and pue_ov_val is not None:
        expected_pue_ov = tot * (1.0 - 1.0 / pue_val)
        if not math.isclose(pue_ov_val, expected_pue_ov, rel_tol=rel_tol, abs_tol=abs_tol):
            return False, "pue_overhead_j_inconsistent_with_total_and_pue"

    if prefill_val is not None and decode_val is not None:
        if not math.isclose(prefill_val + decode_val, tot, rel_tol=rel_tol, abs_tol=abs_tol):
            return False, "phase_energy_sum_inconsistent_with_total_energy_j"

    if (range_min_j is None) != (range_max_j is None):
        return False, "incomplete_range_bounds"
    if range_min_j is not None and range_max_j is not None:
        if not _is_valid_real(range_min_j) or not _is_valid_real(range_max_j):
            return False, "non_finite_range_bounds"
        lo, hi = float(range_min_j), float(range_max_j)
        if lo < 0.0 or hi <= 0.0 or lo > hi:
            return False, "invalid_range_bound_ordering"
        if tot < lo - bound_tol or tot > hi + bound_tol:
            return False, "total_energy_j_outside_reported_range"

    if uncertainty_j is not None:
        if not _is_valid_real(uncertainty_j) or float(uncertainty_j) < 0.0:
            return False, "uncertainty_j_non_finite_or_negative"

    return True, None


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

    @staticmethod
    def _unavailable_result(
        *,
        req: CloudEstimationRequest,
        unavailable_reason: str,
        qualification_reason: str,
        audit: list[TierAuditEntry],
    ) -> CloudEstimationResult:
        return CloudEstimationResult(
            status="UNAVAILABLE",
            qualification_status="UNAVAILABLE",
            qualification_reason=qualification_reason,
            estimation_nature="unavailable",
            is_direct_measurement=False,
            tier="tier_5_unavailable",
            method="unavailable_tier5_fail_closed",
            kind="unavailable",
            domain="cloud_server",
            provider=req.provider if isinstance(req.provider, str) else "",
            model_name=req.model_name if isinstance(req.model_name, str) else "",
            total_energy_j=None,
            it_energy_j=None,
            pue=None,
            pue_overhead_j=None,
            prefill_energy_j=None,
            decode_energy_j=None,
            range_min_j=None,
            range_max_j=None,
            uncertainty_j=None,
            scenario_envelope_semi_width_j=None,
            uncertainty_semantics="unavailable",
            qualified_for_gum=False,
            unavailable_reason=unavailable_reason,
            undocumented_parameters=(),
            provenance=(),
            tier_audit_trail=tuple(audit),
            energy=None,
        )

    def estimate(self, req: CloudEstimationRequest) -> CloudEstimationResult:
        audit: list[TierAuditEntry] = []

        # Uniform Input Validation Gate across ALL Tiers
        input_errors = _validate_request(req)
        if input_errors:
            err_msg = "invalid_request_parameters:" + "; ".join(input_errors)
            audit.append(TierAuditEntry("input_validation", False, err_msg))
            audit.append(TierAuditEntry("tier_5_unavailable", True, "fail_closed_invalid_input_parameters"))
            return self._unavailable_result(
                req=req,
                unavailable_reason=err_msg,
                qualification_reason="unavailable_fail_closed_invalid_input_parameters",
                audit=audit,
            )

        # Tier 1: Calibrated empirical lookup (never guesses unverified leaderboard entries)
        lookup = lookup_empirical_cloud_entry(
            provider=req.provider,
            model_name=req.model_name,
            gpu_id=req.gpu_id,
            quantization=req.quantization,
            batch_policy=req.batch_policy,
            calibration_scope=req.calibration_scope,
            custom_entries=self._empirical_entries,
        )
        if lookup is not None:
            pue = float(req.pue_override) if req.pue_override is not None else float(lookup.pue)
            it_j = (
                float(req.prompt_tokens) * float(lookup.it_energy_per_prompt_token_j)
                + float(req.completion_tokens) * float(lookup.it_energy_per_output_token_j)
            )
            if _is_valid_real(pue) and pue >= 1.0 and _is_valid_real(it_j) and it_j > 0.0:
                total_j = it_j * pue
                pue_ov = total_j - it_j
                prefill_j = float(req.prompt_tokens) * float(lookup.it_energy_per_prompt_token_j) * pue
                decode_j = float(req.completion_tokens) * float(lookup.it_energy_per_output_token_j) * pue
                semi = total_j * lookup.range_rel_half_width if lookup.range_rel_half_width > 0.0 else None
                r_min = max(0.0, total_j - semi) if semi is not None else None
                r_max = total_j + semi if semi is not None else None
                valid_out, out_err = _is_physically_valid_output(
                    total_energy_j=total_j,
                    it_energy_j=it_j,
                    pue=pue,
                    pue_overhead_j=pue_ov,
                    prefill_energy_j=prefill_j,
                    decode_energy_j=decode_j,
                    range_min_j=r_min,
                    range_max_j=r_max,
                    uncertainty_j=semi,
                )
                if valid_out:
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
                            "tier=tier_1_calibrated_empirical",
                            f"entry_id={lookup.entry_id}",
                            f"it_energy_j={it_j:.6f}",
                            f"pue={pue:.4f}",
                        ),
                    )
                    return CloudEstimationResult(
                        status="QUALIFIED",
                        qualification_status="QUALIFIED",
                        qualification_reason="qualified_modelled_estimate_calibrated_empirical_lookup_not_direct_server_meter",
                        estimation_nature="empirical_lookup_model",
                        is_direct_measurement=False,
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
                        prefill_energy_j=prefill_j,
                        decode_energy_j=decode_j,
                        range_min_j=r_min,
                        range_max_j=r_max,
                        uncertainty_j=semi,
                        scenario_envelope_semi_width_j=None,
                        uncertainty_semantics=u_sem,
                        qualified_for_gum=False,
                        unavailable_reason=None,
                        undocumented_parameters=(
                            "remote_provider_runtime_batching_verified_only_for_calibration_scope",
                        ),
                        provenance=(lookup.provenance,),
                        tier_audit_trail=tuple(audit),
                        energy=qty,
                    )
                audit.append(
                    TierAuditEntry("tier_1_calibrated_empirical", False, f"rejected_physically_invalid_estimate:{out_err}")
                )
            else:
                audit.append(
                    TierAuditEntry("tier_1_calibrated_empirical", False, "rejected_invalid_pue_or_non_positive_it_energy")
                )
        else:
            audit.append(
                TierAuditEntry(
                    "tier_1_calibrated_empirical",
                    False,
                    "no_verified_matching_calibrated_lookup",
                )
            )

        # Tier 2: Analytical Roofline phase-aware & MoE-aware
        try:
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
        except ValueError as exc:
            roof = None
            audit.append(TierAuditEntry("tier_2_roofline_analytical", False, f"roofline_validation_error:{exc}"))

        if roof is not None and roof.status == "ok" and roof.energy is not None and roof.total_energy_j is not None:
            valid_out, out_err = _is_physically_valid_output(
                total_energy_j=roof.total_energy_j,
                it_energy_j=roof.it_energy_j,
                pue=roof.pue,
                pue_overhead_j=roof.pue_overhead_j,
                prefill_energy_j=roof.prefill_energy_j,
                decode_energy_j=roof.decode_energy_j,
                range_min_j=roof.range_min_j,
                range_max_j=roof.range_max_j,
                uncertainty_j=None,
            )
            if valid_out:
                audit.append(
                    TierAuditEntry(
                        "tier_2_roofline_analytical",
                        True,
                        f"matched:{roof.model_id}@{roof.gpu_id}(tp={roof.tp},moe={roof.is_moe})",
                    )
                )
                return CloudEstimationResult(
                    status="QUALIFIED",
                    qualification_status="QUALIFIED",
                    qualification_reason="qualified_modelled_estimate_analytical_roofline_unverified_provider_runtime",
                    estimation_nature="analytical_roofline_model",
                    is_direct_measurement=False,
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
                    uncertainty_j=None,
                    scenario_envelope_semi_width_j=roof.scenario_envelope_semi_width_j,
                    uncertainty_semantics="analytical_scenario_envelope_non_metrological",
                    qualified_for_gum=False,
                    unavailable_reason=None,
                    undocumented_parameters=roof.undocumented_parameters,
                    provenance=roof.provenance,
                    tier_audit_trail=tuple(audit),
                    energy=roof.energy,
                )
            audit.append(
                TierAuditEntry("tier_2_roofline_analytical", False, f"rejected_physically_invalid_estimate:{out_err}")
            )
        elif roof is not None:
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
            eco_total_j = eco.total_energy_j
            eco_it_j = eco.it_energy_j
            eco_pue = eco.pue
            eco_pue_ov = eco.pue_overhead_j
            eco_r_min = eco.range_min_j
            eco_r_max = eco.range_max_j
            eco_unc_j = eco.uncertainty_semi_width_j
            eco_energy = eco.energy
            eco_undoc: list[str] = [
                "ecologits_parametric_model_proprietary_serving_stack_unobserved",
            ]
            # Validate raw EcoLogits output first so pue_override cannot mask an inconsistent backend
            valid_out, out_err = _is_physically_valid_output(
                total_energy_j=eco_total_j,
                it_energy_j=eco_it_j,
                pue=eco_pue,
                pue_overhead_j=eco_pue_ov,
                range_min_j=eco_r_min,
                range_max_j=eco_r_max,
                uncertainty_j=eco_unc_j,
            )
            if valid_out and req.pue_override is not None:
                pue_ov_val = float(req.pue_override)
                if eco_it_j is not None and _is_valid_real(eco_it_j) and eco_it_j > 0.0:
                    scale = (pue_ov_val / eco_pue) if (eco_pue is not None and eco_pue >= 1.0) else None
                    eco_pue = pue_ov_val
                    eco_total_j = eco_it_j * pue_ov_val
                    eco_pue_ov = eco_total_j - eco_it_j
                    if scale is not None and eco_r_min is not None and eco_r_max is not None:
                        eco_r_min = eco_r_min * scale
                        eco_r_max = eco_r_max * scale
                        eco_unc_j = 0.5 * (eco_r_max - eco_r_min)
                    eco_energy = replace(
                        eco_energy,
                        joules=eco_total_j,
                        uncertainty_j=eco_unc_j,
                        conservative_bound_j=eco_unc_j,
                    )
                    valid_out, out_err = _is_physically_valid_output(
                        total_energy_j=eco_total_j,
                        it_energy_j=eco_it_j,
                        pue=eco_pue,
                        pue_overhead_j=eco_pue_ov,
                        range_min_j=eco_r_min,
                        range_max_j=eco_r_max,
                        uncertainty_j=eco_unc_j,
                    )
                else:
                    eco_undoc.append("pue_override_unapplicable_missing_ecologits_it_energy_split")

            if valid_out:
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
                    qualification_status="QUALIFIED",
                    qualification_reason="qualified_modelled_estimate_external_parametric_ecologits",
                    estimation_nature="external_parametric_model",
                    is_direct_measurement=False,
                    tier="tier_3_ecologits",
                    method=eco_energy.method,
                    kind="modelled",
                    domain="cloud_server",
                    provider=req.provider,
                    model_name=req.model_name,
                    total_energy_j=eco_total_j,
                    it_energy_j=eco_it_j,
                    pue=eco_pue,
                    pue_overhead_j=eco_pue_ov,
                    prefill_energy_j=None,
                    decode_energy_j=None,
                    range_min_j=eco_r_min,
                    range_max_j=eco_r_max,
                    uncertainty_j=eco_unc_j,
                    scenario_envelope_semi_width_j=None,
                    uncertainty_semantics=eco_energy.uncertainty_semantics or "unavailable",
                    qualified_for_gum=False,
                    unavailable_reason=None,
                    undocumented_parameters=tuple(eco_undoc),
                    provenance=(eco_prov,),
                    tier_audit_trail=tuple(audit),
                    energy=eco_energy,
                )
            audit.append(
                TierAuditEntry("tier_3_ecologits", False, f"rejected_physically_invalid_estimate:{out_err}")
            )
        else:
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
                ss_pue_default = getattr(ss_est, "pue", None)
                ss_total_j = qty.joules
                ss_it_j: float | None = None
                ss_pue: float | None = float(ss_pue_default) if _is_valid_real(ss_pue_default) and float(ss_pue_default) >= 1.0 else None
                ss_pue_ov: float | None = None

                ss_energy = qty
                if ss_pue is not None:
                    ss_it_j = ss_total_j / ss_pue
                    if req.pue_override is not None:
                        ss_pue = float(req.pue_override)
                        ss_total_j = ss_it_j * ss_pue
                        ss_energy = replace(qty, joules=ss_total_j)
                    ss_pue_ov = ss_total_j - ss_it_j

                valid_out, out_err = _is_physically_valid_output(
                    total_energy_j=ss_total_j,
                    it_energy_j=ss_it_j,
                    pue=ss_pue,
                    pue_overhead_j=ss_pue_ov,
                )
                if valid_out:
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
                        qualification_status="QUALIFIED",
                        qualification_reason="qualified_modelled_estimate_caller_supplied_parametric_sweetspot",
                        estimation_nature="caller_parametric_model",
                        is_direct_measurement=False,
                        tier="tier_4_parametric_documented",
                        method=ss_energy.method,
                        kind="modelled",
                        domain="cloud_server",
                        provider=req.provider,
                        model_name=req.model_name,
                        total_energy_j=ss_total_j,
                        it_energy_j=ss_it_j,
                        pue=ss_pue,
                        pue_overhead_j=ss_pue_ov,
                        prefill_energy_j=None,
                        decode_energy_j=None,
                        range_min_j=None,
                        range_max_j=None,
                        uncertainty_j=None,
                        scenario_envelope_semi_width_j=None,
                        uncertainty_semantics="unavailable",
                        qualified_for_gum=False,
                        unavailable_reason=None,
                        undocumented_parameters=(
                            "parametric_extrapolation_outside_calibration_grid_unverified",
                        ),
                        provenance=(prov,),
                        tier_audit_trail=tuple(audit),
                        energy=ss_energy,
                    )
                audit.append(
                    TierAuditEntry(
                        "tier_4_parametric_documented",
                        False,
                        f"rejected_physically_invalid_estimate:{out_err}",
                    )
                )
            else:
                audit.append(
                    TierAuditEntry("tier_4_parametric_documented", False, "sweetspot_returned_none")
                )
        else:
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
        return self._unavailable_result(
            req=req,
            unavailable_reason=reason_summary,
            qualification_reason="unavailable_fail_closed_no_qualified_cloud_estimate",
            audit=audit,
        )
