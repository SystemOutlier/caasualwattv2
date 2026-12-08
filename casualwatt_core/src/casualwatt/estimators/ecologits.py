"""EcoLogits cloud energy model adapter (domain=cloud_server, kind=modelled)."""
from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any, Callable, Optional

from ..domain import EnergyKind, EnergyQuantity

__all__ = [
    "ECOLOGITS_PROVIDER_ALIASES",
    "ECOLOGITS_SUPPORTED_PROVIDERS",
    "EcoLogitsEstimate",
    "EcoloCloudEstimator",
    "normalize_ecologits_provider",
]

ECOLOGITS_SUPPORTED_PROVIDERS = {
    "chat_completions": (
        "anthropic",
        "azure_openai",
        "cohere",
        "google_genai",
        "huggingface_hub",
        "litellm",
        "mistralai",
        "openai",
    ),
    "video_impacts": ("bytedance", "kling_ai", "runway"),
}

ECOLOGITS_PROVIDER_ALIASES: dict[str, str] = {
    "gemini": "google_genai",
    "google": "google_genai",
    "mistral": "mistralai",
    "huggingface": "huggingface_hub",
    "hf": "huggingface_hub",
}

_KWH_TO_JOULES = 3_600_000.0


def normalize_ecologits_provider(provider: str) -> str:
    cleaned = (provider or "").strip().lower()
    return ECOLOGITS_PROVIDER_ALIASES.get(cleaned, cleaned)


def _extract_kwh_bounds(val: Any) -> tuple[float, float | None, float | None] | None:
    """Extract (mid_kwh, min_kwh, max_kwh) preserving RangeValue(min, max) cleanly."""
    if val is None:
        return None
    if isinstance(val, dict) and "min" in val and "max" in val:
        lo = float(val["min"])
        hi = float(val["max"])
    elif hasattr(val, "min") and hasattr(val, "max"):
        lo = float(val.min)
        hi = float(val.max)
    else:
        scalar = float(val)
        if not math.isfinite(scalar) or scalar < 0.0:
            return None
        return scalar, None, None
    if not (math.isfinite(lo) and math.isfinite(hi)) or lo < 0.0 or hi < lo:
        return None
    return 0.5 * (lo + hi), lo, hi


@dataclass(frozen=True, slots=True)
class EcoLogitsEstimate:
    """Structured result from EcoLogits preserving range bounds, latency, and IT/PUE split."""

    status: str  # ok | unavailable | unsupported | error
    reason: str | None
    energy: EnergyQuantity | None
    total_energy_j: float | None
    range_min_j: float | None
    range_max_j: float | None
    uncertainty_semi_width_j: float | None
    it_energy_j: float | None
    pue: float | None
    pue_overhead_j: float | None
    request_latency_used_s: float | None
    provider: str
    model_name: str
    electricity_mix_zone: str
    notes: tuple[str, ...] = ()


class EcoloCloudEstimator:
    """Wrap optional ``ecologits`` library or an injected backend; fail closed without proxy fallbacks."""

    method = "ecologits-modelled"
    domain = "cloud_server"

    def __init__(self, *, backend: Callable[..., object] | None = None):
        self._backend = backend

    def _default_backend(
        self,
        model_name: str,
        prompt_tokens: int | None,
        completion_tokens: int,
        duration_s: float | None,
        provider: str,
        electricity_mix_zone: str | None,
    ) -> dict[str, Any]:
        del prompt_tokens  # EcoLogits llm_impacts currently models energy from output tokens & request_latency
        normalized_provider = normalize_ecologits_provider(provider)
        candidates: list[tuple[str, str]] = []
        if normalized_provider in ("groq", "openrouter"):
            prefix = f"{normalized_provider}/"
            prim_model = model_name if model_name.startswith(prefix) else f"{prefix}{model_name}"
            candidates.append(("litellm", prim_model))
            if normalized_provider == "openrouter" and "/" in model_name:
                vendor_raw, rest_raw = model_name.split("/", 1)
                vendor_low = vendor_raw.strip().lower()
                rest_clean = rest_raw.split(":", 1)[0].strip()
                openrouter_vendor_map = {
                    "openai": "openai",
                    "anthropic": "anthropic",
                    "google": "google_genai",
                    "mistralai": "mistralai",
                    "cohere": "cohere",
                }
                if vendor_low in openrouter_vendor_map:
                    mapped_p = openrouter_vendor_map[vendor_low]
                    candidates.append((mapped_p, rest_clean))
                    if rest_clean != rest_raw.strip():
                        candidates.append((mapped_p, rest_raw.strip()))
                else:
                    full_clean = f"{vendor_raw.strip()}/{rest_clean}"
                    candidates.append(("huggingface_hub", full_clean))
                    candidates.append(("litellm", rest_clean))
            elif normalized_provider == "groq":
                candidates.append(("litellm", model_name))
        else:
            if normalized_provider not in ECOLOGITS_SUPPORTED_PROVIDERS["chat_completions"]:
                return {
                    "status": "unsupported",
                    "reason": f"unsupported_ecologits_provider:{provider}",
                }
            candidates.append((normalized_provider, model_name))

        # Deduplicate preserving order
        seen_cand: set[tuple[str, str]] = set()
        unique_candidates: list[tuple[str, str]] = []
        for c in candidates:
            if c not in seen_cand and c[1]:
                seen_cand.add(c)
                unique_candidates.append(c)

        try:
            from ecologits.tracers.utils import llm_impacts  # type: ignore[import-not-found]
        except ImportError:
            return {
                "status": "unavailable",
                "reason": "ecologits_package_not_installed",
            }
        except Exception as exc:
            return {
                "status": "error",
                "reason": f"ecologits_import_error:{type(exc).__name__}:{exc}",
            }

        zone = electricity_mix_zone or "WOR"
        impacts = None
        used_provider = unique_candidates[0][0]
        last_err: str | None = None

        for cand_prov, cand_model in unique_candidates:
            kwargs: dict[str, Any] = {
                "provider": cand_prov,
                "model_name": cand_model,
                "output_token_count": int(completion_tokens),
                "electricity_mix_zone": zone,
            }
            if duration_s is not None:
                kwargs["request_latency"] = float(duration_s)

            try:
                cand_impacts = llm_impacts(**kwargs)
            except TypeError as exc:
                if duration_s is None and "request_latency" not in kwargs:
                    try:
                        cand_impacts = llm_impacts(**kwargs, request_latency=None)
                    except Exception as inner_exc:
                        last_err = f"ecologits_call_failed:{type(inner_exc).__name__}:{inner_exc}"
                        continue
                else:
                    last_err = f"ecologits_call_failed:{type(exc).__name__}:{exc}"
                    continue
            except Exception as exc:
                last_err = f"ecologits_call_failed:{type(exc).__name__}:{exc}"
                continue

            if cand_impacts is not None:
                impacts = cand_impacts
                used_provider = cand_prov
                break

        normalized_provider = used_provider
        if impacts is None:
            if last_err is not None:
                return {"status": "error", "reason": last_err}
            return {
                "status": "unsupported",
                "reason": f"ecologits_returned_none_for:{provider}/{model_name}",
            }

        energy_obj = getattr(impacts, "energy", None)
        if energy_obj is None:
            usage = getattr(impacts, "usage", None)
            energy_obj = getattr(usage, "energy", None) if usage is not None else None
        if energy_obj is None:
            return {
                "status": "unsupported",
                "reason": f"ecologits_missing_energy_attribute:{normalized_provider}/{model_name}",
            }

        val = getattr(energy_obj, "value", energy_obj)
        bounds_kwh = _extract_kwh_bounds(val)
        if bounds_kwh is None:
            return {
                "status": "error",
                "reason": "ecologits_invalid_energy_value",
            }
        mid_kwh, min_kwh, max_kwh = bounds_kwh
        total_energy_j = mid_kwh * _KWH_TO_JOULES
        range_min_j = min_kwh * _KWH_TO_JOULES if min_kwh is not None else None
        range_max_j = max_kwh * _KWH_TO_JOULES if max_kwh is not None else None

        # Extract IT vs PUE only if explicitly exposed by EcoLogits impacts (never fabricate PUE)
        pue_raw = getattr(impacts, "pue", None)
        if pue_raw is None:
            usage = getattr(impacts, "usage", None)
            pue_raw = getattr(usage, "pue", None) if usage is not None else None
        pue_val: float | None = None
        if pue_raw is not None:
            try:
                pue_candidate = float(getattr(pue_raw, "value", pue_raw))
                if math.isfinite(pue_candidate) and pue_candidate >= 1.0:
                    pue_val = pue_candidate
            except (TypeError, ValueError):
                pue_val = None

        it_energy_j: float | None = None
        pue_overhead_j: float | None = None
        if pue_val is not None and pue_val > 0.0:
            it_energy_j = total_energy_j / pue_val
            pue_overhead_j = total_energy_j - it_energy_j

        notes = [f"zone={zone}", f"provider={normalized_provider}"]
        if duration_s is not None:
            notes.append(f"request_latency_s={float(duration_s):.6f}")
        else:
            notes.append("request_latency_s=unprovided_ecologits_internal")
        if pue_val is None:
            notes.append("it_pue_split=not_exposed_by_ecologits_impacts")
        else:
            notes.append(f"pue={pue_val:.4f}")

        return {
            "status": "ok",
            "energy_j": total_energy_j,
            "range_min_j": range_min_j,
            "range_max_j": range_max_j,
            "it_energy_j": it_energy_j,
            "pue": pue_val,
            "pue_overhead_j": pue_overhead_j,
            "request_latency_used_s": float(duration_s) if duration_s is not None else None,
            "notes": notes,
        }

    def estimate_detailed(
        self,
        *,
        model_name: str,
        prompt_tokens: int | None = None,
        completion_tokens: int = 0,
        duration_s: float | None = None,
        provider: str = "openai",
        electricity_mix_zone: Optional[str] = None,
    ) -> EcoLogitsEstimate:
        if not isinstance(model_name, str) or not model_name.strip():
            raise ValueError("model_name is required")
        if prompt_tokens is not None and int(prompt_tokens) < 0:
            raise ValueError("prompt_tokens must be non-negative")
        if int(completion_tokens) < 0:
            raise ValueError("completion_tokens must be non-negative")
        validated_duration: float | None = None
        if duration_s is not None:
            validated_duration = float(duration_s)
            if not math.isfinite(validated_duration) or validated_duration <= 0.0:
                raise ValueError("duration_s must be finite and > 0 when provided")

        zone = electricity_mix_zone or "WOR"
        norm_provider = normalize_ecologits_provider(provider)
        runner = self._backend or self._default_backend

        try:
            result = runner(
                model_name,
                prompt_tokens,
                int(completion_tokens),
                validated_duration,
                provider,
                electricity_mix_zone,
            )
        except Exception as exc:
            return EcoLogitsEstimate(
                status="error",
                reason=f"ecologits_backend_exception:{type(exc).__name__}:{exc}",
                energy=None,
                total_energy_j=None,
                range_min_j=None,
                range_max_j=None,
                uncertainty_semi_width_j=None,
                it_energy_j=None,
                pue=None,
                pue_overhead_j=None,
                request_latency_used_s=validated_duration,
                provider=norm_provider,
                model_name=model_name,
                electricity_mix_zone=zone,
            )

        if result is None:
            return EcoLogitsEstimate(
                status="unavailable",
                reason="ecologits_backend_returned_none",
                energy=None,
                total_energy_j=None,
                range_min_j=None,
                range_max_j=None,
                uncertainty_semi_width_j=None,
                it_energy_j=None,
                pue=None,
                pue_overhead_j=None,
                request_latency_used_s=validated_duration,
                provider=norm_provider,
                model_name=model_name,
                electricity_mix_zone=zone,
            )

        def _get(field: str, default: Any = None) -> Any:
            return result.get(field, default) if isinstance(result, dict) else getattr(result, field, default)

        status = str(_get("status", "ok"))
        reason = _get("reason", None)
        energy_j_raw = _get("energy_j", None)
        if status != "ok" or energy_j_raw is None:
            return EcoLogitsEstimate(
                status=status if status != "ok" else "unavailable",
                reason=reason or "ecologits_energy_unavailable",
                energy=None,
                total_energy_j=None,
                range_min_j=None,
                range_max_j=None,
                uncertainty_semi_width_j=None,
                it_energy_j=None,
                pue=None,
                pue_overhead_j=None,
                request_latency_used_s=_get("request_latency_used_s", validated_duration),
                provider=norm_provider,
                model_name=model_name,
                electricity_mix_zone=zone,
                notes=tuple(_get("notes", ()) or ()),
            )

        total_energy_j = float(energy_j_raw)
        if not math.isfinite(total_energy_j) or total_energy_j < 0.0:
            return EcoLogitsEstimate(
                status="error",
                reason="ecologits_non_finite_or_negative_energy",
                energy=None,
                total_energy_j=None,
                range_min_j=None,
                range_max_j=None,
                uncertainty_semi_width_j=None,
                it_energy_j=None,
                pue=None,
                pue_overhead_j=None,
                request_latency_used_s=validated_duration,
                provider=norm_provider,
                model_name=model_name,
                electricity_mix_zone=zone,
            )

        min_j_raw = _get("range_min_j", None)
        max_j_raw = _get("range_max_j", None)
        range_min_j = float(min_j_raw) if min_j_raw is not None else None
        range_max_j = float(max_j_raw) if max_j_raw is not None else None
        semi_width_j: float | None = None
        if range_min_j is not None and range_max_j is not None:
            if not (math.isfinite(range_min_j) and math.isfinite(range_max_j)) or range_max_j < range_min_j:
                return EcoLogitsEstimate(
                    status="error",
                    reason="ecologits_invalid_range_bounds",
                    energy=None,
                    total_energy_j=None,
                    range_min_j=None,
                    range_max_j=None,
                    uncertainty_semi_width_j=None,
                    it_energy_j=None,
                    pue=None,
                    pue_overhead_j=None,
                    request_latency_used_s=validated_duration,
                    provider=norm_provider,
                    model_name=model_name,
                    electricity_mix_zone=zone,
                )
            total_energy_j = 0.5 * (range_min_j + range_max_j)
            semi_width_j = 0.5 * (range_max_j - range_min_j)

        it_raw = _get("it_energy_j", None)
        pue_raw = _get("pue", None)
        pue_ov_raw = _get("pue_overhead_j", None)
        it_energy_j = float(it_raw) if it_raw is not None else None
        pue_val = float(pue_raw) if pue_raw is not None else None
        pue_overhead_j = float(pue_ov_raw) if pue_ov_raw is not None else None
        if pue_overhead_j is None and it_energy_j is not None:
            pue_overhead_j = max(0.0, total_energy_j - it_energy_j)

        req_lat_used = _get("request_latency_used_s", validated_duration)
        raw_notes = list(_get("notes", ()) or ())
        if range_min_j is not None and range_max_j is not None:
            raw_notes.append(f"range_min_j={range_min_j:.6f}")
            raw_notes.append(f"range_max_j={range_max_j:.6f}")
            raw_notes.append(f"uncertainty_semi_width_j={semi_width_j:.6f}")
        if it_energy_j is not None:
            raw_notes.append(f"it_energy_j={it_energy_j:.6f}")
        if pue_overhead_j is not None:
            raw_notes.append(f"pue_overhead_j={pue_overhead_j:.6f}")

        if prompt_tokens is not None and self._backend is None:
            raw_notes.append("prompt_tokens_supplied_but_not_used_by_ecologits_backend")
        notes = tuple(dict.fromkeys(str(n) for n in raw_notes))
        inputs = ["model_name", "completion_tokens", "provider"]
        if prompt_tokens is not None and self._backend is not None:
            inputs.append("prompt_tokens")
        if validated_duration is not None:
            inputs.append("duration_s")

        energy = EnergyQuantity(
            joules=total_energy_j,
            kind=EnergyKind.MODELLED,
            method=self.method,
            domain=self.domain,
            uncertainty_j=semi_width_j,
            conservative_bound_j=semi_width_j,
            uncertainty_semantics=(
                "modelled_range_interval_semi_width"
                if semi_width_j is not None
                else "unavailable"
            ),
            qualified_for_gum=False,
            inputs=tuple(inputs),
            notes=(
                "modelled estimate from EcoLogits (datasheet-based, not a direct measurement)",
                f"provider={norm_provider}",
                *notes,
            ),
        )

        return EcoLogitsEstimate(
            status="ok",
            reason=None,
            energy=energy,
            total_energy_j=total_energy_j,
            range_min_j=range_min_j,
            range_max_j=range_max_j,
            uncertainty_semi_width_j=semi_width_j,
            it_energy_j=it_energy_j,
            pue=pue_val,
            pue_overhead_j=pue_overhead_j,
            request_latency_used_s=req_lat_used,
            provider=norm_provider,
            model_name=model_name,
            electricity_mix_zone=zone,
            notes=notes,
        )

    def estimate(
        self,
        *,
        model_name: str,
        prompt_tokens: int | None = None,
        completion_tokens: int = 0,
        duration_s: float | None = None,
        provider: str = "openai",
        electricity_mix_zone: Optional[str] = None,
    ) -> Optional[EnergyQuantity]:
        return self.estimate_detailed(
            model_name=model_name,
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            duration_s=duration_s,
            provider=provider,
            electricity_mix_zone=electricity_mix_zone,
        ).energy

