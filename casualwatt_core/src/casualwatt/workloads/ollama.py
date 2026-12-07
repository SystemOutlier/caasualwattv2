"""Replaceable Ollama InferenceBackend using stdlib urllib (zero runtime deps)."""
from __future__ import annotations

import json
import os
import time
from typing import Any, Callable
import urllib.error
import urllib.parse
import urllib.request

__all__ = ["OllamaBackend", "InferenceOutcome"]

_DEFAULT_OLLAMA_HOST = "http://127.0.0.1:11434"
_WILDCARD_HOSTS = {"0.0.0.0", "::", "*", ""}


def _normalize_ollama_host(raw: str | None) -> str:
    """Normalize OLLAMA_HOST (which on Windows is often a bind address like 0.0.0.0) into a connectable URL."""
    val = (raw or "").strip().rstrip("/")
    if not val:
        return _DEFAULT_OLLAMA_HOST
    if not val.startswith(("http://", "https://")):
        val = "http://" + val
    parsed = urllib.parse.urlsplit(val)
    scheme = parsed.scheme or "http"
    hostname = parsed.hostname or ""
    if hostname in _WILDCARD_HOSTS:
        hostname = "127.0.0.1"
    port = parsed.port
    if port is None and scheme == "http" and ":" not in parsed.netloc.split("]")[-1]:
        port = 11434
    host_fmt = f"[{hostname}]" if ":" in hostname else hostname
    netloc = f"{host_fmt}:{port}" if port is not None else host_fmt
    path = parsed.path.rstrip("/")
    return f"{scheme}://{netloc}{path}"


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
        self._host = _normalize_ollama_host(host or os.environ.get("OLLAMA_HOST", _DEFAULT_OLLAMA_HOST))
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

    def unload_model(self, model: str) -> dict[str, Any]:
        """Explicitly evict a resident Ollama model from VRAM/RAM using keep_alive=0."""
        payload: dict[str, Any] = {
            "model": model,
            "prompt": "",
            "stream": False,
            "keep_alive": 0,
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
        return {
            "model": model,
            "unloaded": True,
            "latency_s": time.monotonic() - started,
            "raw": data,
        }

    def run(
        self,
        *,
        model: str,
        prompt: str,
        temperature: float = 0.2,
        num_predict: int = 256,
        think: bool | None = None,
        stream: bool = False,
        on_first_token: Callable[[], None] | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "model": model,
            "prompt": prompt,
            "stream": bool(stream),
            "options": {
                "temperature": float(temperature),
                "num_predict": int(num_predict),
                "num_ctx": self._num_ctx,
            },
            "keep_alive": self._keep_alive,
        }
        if think is not None:
            payload["think"] = bool(think)
        started = time.monotonic()
        first_token_monotonic_s: float | None = None
        response_parts: list[str] = []
        thinking_parts: list[str] = []
        data: dict[str, Any] = {}

        if self._poster is not None:
            response = self._poster(self._endpoint, json=payload, timeout=self._timeout_s)
            raise_for_status = getattr(response, "raise_for_status", None)
            if callable(raise_for_status):
                raise_for_status()
            data = response.json() if hasattr(response, "json") else dict(response)
            if on_first_token is not None and (data.get("response") or data.get("thinking")):
                first_token_monotonic_s = time.monotonic()
                on_first_token()
        elif stream:
            raw_bytes = json.dumps(payload).encode("utf-8")
            req = urllib.request.Request(
                self._endpoint,
                data=raw_bytes,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=self._timeout_s) as resp:
                for raw_line in resp:
                    line = raw_line.decode("utf-8").strip()
                    if not line:
                        continue
                    chunk = json.loads(line)
                    tok = str(chunk.get("response") or "")
                    thk = str(chunk.get("thinking") or "")
                    if tok:
                        response_parts.append(tok)
                    if thk:
                        thinking_parts.append(thk)
                    if first_token_monotonic_s is None and (tok or thk):
                        first_token_monotonic_s = time.monotonic()
                        if on_first_token is not None:
                            on_first_token()
                    if chunk.get("done"):
                        data = chunk
                        break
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
        observed_ttft_s = (
            (first_token_monotonic_s - started)
            if first_token_monotonic_s is not None
            else (load_s + prompt_eval_s)
        )
        text = "".join(response_parts) if stream and response_parts else str(data.get("response") or "")
        thinking = "".join(thinking_parts) if stream and thinking_parts else str(data.get("thinking") or "")
        return InferenceOutcome(
            text=text,
            thinking=thinking,
            prompt_tokens=int(data.get("prompt_eval_count") or 0),
            completion_tokens=int(data.get("eval_count") or 0),
            latency_s=latency_s,
            load_duration_s=load_s,
            prompt_eval_duration_s=prompt_eval_s,
            eval_duration_s=eval_s,
            ttft_s=observed_ttft_s,
            raw=data,
        )
