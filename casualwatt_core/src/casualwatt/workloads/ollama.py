"""Replaceable Ollama InferenceBackend using stdlib urllib (zero runtime deps)."""
from __future__ import annotations

import json
import os
import time
from typing import Any, Callable
import urllib.error
import urllib.request

__all__ = ["OllamaBackend", "InferenceOutcome"]

_DEFAULT_OLLAMA_HOST = "http://127.0.0.1:11434"


class InferenceOutcome(dict):
    """Normalized inference result: text, token counts, timings, raw JSON."""


class OllamaBackend:
    """Ollama ``/api/generate`` client implementing the ``InferenceBackend`` port.

    Token counts are strictly the server's own reported counts; never estimated.
    """

    def __init__(
        self,
        *,
        host: str | None = None,
        timeout_s: float = 120.0,
        num_ctx: int = 8192,
        keep_alive: int = -1,
        poster: Callable[..., object] | None = None,
    ):
        self._host = (host or os.environ.get("OLLAMA_HOST", _DEFAULT_OLLAMA_HOST)).rstrip("/")
        if not self._host.startswith(("http://", "https://")):
            self._host = "http://" + self._host
        self._endpoint = f"{self._host}/api/generate"
        self._timeout_s = float(timeout_s)
        self._num_ctx = int(num_ctx)
        self._keep_alive = int(keep_alive)
        self._poster = poster

    def list_models(self) -> list[str]:
        """Query locally installed Ollama models from ``/api/tags``."""
        req = urllib.request.Request(f"{self._host}/api/tags", method="GET")
        with urllib.request.urlopen(req, timeout=min(self._timeout_s, 5.0)) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        return [str(m["name"]) for m in payload.get("models", []) if "name" in m]

    def run(
        self,
        *,
        model: str,
        prompt: str,
        temperature: float = 0.2,
        num_predict: int = 256,
    ) -> dict[str, Any]:
        payload = {
            "model": model,
            "prompt": prompt,
            "stream": False,
            "options": {
                "temperature": float(temperature),
                "num_predict": int(num_predict),
                "num_ctx": self._num_ctx,
            },
            "keep_alive": self._keep_alive,
        }
        started = time.monotonic()
        if self._poster is not None:
            response = self._poster(self._endpoint, json=payload, timeout=self._timeout_s)
            raise_for_status = getattr(response, "raise_for_status", None)
            if callable(raise_for_status):
                raise_for_status()
            data = response.json() if hasattr(response, "json") else dict(response)
        else:
            raw_bytes = json.dumps(payload).encode("utf-8")
            req = urllib.request.Request(
                self._endpoint,
                data=raw_bytes,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=self._timeout_s) as resp:
                data = json.loads(resp.read().decode("utf-8"))

        latency_s = time.monotonic() - started
        load_s = float(data.get("load_duration") or 0) / 1e9
        prompt_eval_s = float(data.get("prompt_eval_duration") or 0) / 1e9
        eval_s = float(data.get("eval_duration") or 0) / 1e9
        return InferenceOutcome(
            text=str(data.get("response") or ""),
            prompt_tokens=int(data.get("prompt_eval_count") or 0),
            completion_tokens=int(data.get("eval_count") or 0),
            latency_s=latency_s,
            load_duration_s=load_s,
            prompt_eval_duration_s=prompt_eval_s,
            eval_duration_s=eval_s,
            ttft_s=load_s + prompt_eval_s,
            raw=data,
        )
