"""LM Evaluation Harness adapter implementing InferenceBackend."""
from __future__ import annotations

from typing import Callable

__all__ = ["LMEvaluationHarnessBackend", "HarnessUnavailable"]


class HarnessUnavailable(RuntimeError):
    """lm_eval is not installed or the harness runner is not configured."""


class LMEvaluationHarnessBackend:
    """Delegate bounded benchmark tasks to lm_eval or an injected callable."""

    def __init__(self, *, runner: Callable[..., object] | None = None):
        self._runner = runner

    def _default_runner(self, model: str, prompt: str, num_predict: int):
        try:
            import lm_eval  # noqa: F401
        except Exception as exc:
            raise HarnessUnavailable(f"lm_eval not installed: {type(exc).__name__}: {exc}") from exc
        raise HarnessUnavailable(
            "default lm_eval runner not wired; inject a runner callable (no fabricated result)"
        )

    def run(
        self,
        *,
        model: str,
        prompt: str,
        temperature: float = 0.0,
        num_predict: int = 256,
    ) -> dict[str, object]:
        del temperature
        runner = self._runner or self._default_runner
        result = runner(model, prompt, num_predict)
        if isinstance(result, dict):
            return {
                "text": result.get("text", ""),
                "prompt_tokens": int(result.get("prompt_tokens") or 0),
                "completion_tokens": int(result.get("completion_tokens") or 0),
                "latency_s": result.get("latency_s"),
                "raw": result,
            }
        return {
            "text": str(result),
            "prompt_tokens": 0,
            "completion_tokens": 0,
            "latency_s": None,
            "raw": {"result": result},
        }
