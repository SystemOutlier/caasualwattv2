"""Orthogonal Track A (LLM Tool-Calling) vs Track B (Python-Orchestrated) MUDILab strategies."""
from __future__ import annotations

from .runner import STRATEGIES, run_strategy

__all__ = ["STRATEGIES", "run_strategy"]
