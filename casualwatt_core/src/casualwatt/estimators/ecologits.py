"""EcoLogits cloud energy model adapter (domain=cloud_server, kind=modelled)."""
from __future__ import annotations

from typing import Callable, Optional

from ..domain import EnergyKind, EnergyQuantity

__all__ = ["ECOLOGITS_SUPPORTED_PROVIDERS", "EcoloCloudEstimator"]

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


class EcoloCloudEstimator:
    """Wrap optional ``ecologits`` library or an injected backend; returns None if missing."""

    method = "ecologits-modelled"
    domain = "cloud_server"

    def __init__(self, *, backend: Callable[..., object] | None = None):
        self._backend = backend

    def _default_backend(
        self,
        model_name: str,
        prompt_tokens: int,
        completion_tokens: int,
        duration_s: float,
        provider: str,
        electricity_mix_zone: str | None,
    ):
        del prompt_tokens, duration_s
        try:
            from ecologits.tracers.utils import llm_impacts  # type: ignore[import-not-found]
        except Exception:
            return None
        impacts = llm_impacts(
            provider=provider,
            model_name=model_name,
            output_token_count=int(completion_tokens),
            request_latency=1.0,
            electricity_mix_zone=electricity_mix_zone or "WOR",
        )
        energy = getattr(impacts, "energy", None)
        if energy is None:
            return None
        val = getattr(energy, "value", energy)
        try:
            kwh = float(val.min + val.max) / 2.0 if hasattr(val, "min") and hasattr(val, "max") else float(val)
        except Exception:
            return None
        return {"energy_j": kwh * 3_600_000.0, "notes": [f"zone={electricity_mix_zone or 'WOR'}"]}

    def estimate(
        self,
        *,
        model_name: str,
        prompt_tokens: int,
        completion_tokens: int,
        duration_s: float,
        provider: str = "openai",
        electricity_mix_zone: Optional[str] = None,
    ) -> Optional[EnergyQuantity]:
        runner = self._backend or self._default_backend
        result = runner(
            model_name,
            prompt_tokens,
            completion_tokens,
            duration_s,
            provider,
            electricity_mix_zone,
        )
        if result is None:
            return None
        energy_j = result.get("energy_j") if isinstance(result, dict) else getattr(result, "energy_j", None)
        if energy_j is None:
            return None
        raw_notes = result.get("notes") if isinstance(result, dict) else getattr(result, "notes", ())
        notes = tuple(raw_notes or ())
        return EnergyQuantity(
            joules=float(energy_j),
            kind=EnergyKind.MODELLED,
            method=self.method,
            domain=self.domain,
            uncertainty_j=None,
            inputs=("model_name", "prompt_tokens", "completion_tokens", "duration_s", "provider"),
            notes=(
                "modelled estimate from EcoLogits (datasheet-based, not a direct measurement)",
                f"provider={provider}",
                *notes,
            ),
        )
