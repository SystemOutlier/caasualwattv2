"""Pure per-token and per-correct-answer derivations (no hidden zeros)."""
from __future__ import annotations

__all__ = [
    "energy_per_total_token_j",
    "energy_per_output_token_j",
    "tokens_per_joule",
    "kwh_per_million_tokens",
    "energy_per_correct_answer_j",
]


def _finite(value: float | None) -> float | None:
    if value is None:
        return None
    v = float(value)
    return v if v == v and abs(v) != float("inf") else None


def energy_per_total_token_j(energy_j: float | None, total_tokens: int | None) -> float | None:
    energy = _finite(energy_j)
    if energy is None or total_tokens is None or total_tokens <= 0:
        return None
    return round(energy / total_tokens, 9)


def energy_per_output_token_j(energy_j: float | None, output_tokens: int | None) -> float | None:
    energy = _finite(energy_j)
    if energy is None or output_tokens is None or output_tokens <= 0:
        return None
    return round(energy / output_tokens, 9)


def tokens_per_joule(energy_j: float | None, total_tokens: int | None) -> float | None:
    energy = _finite(energy_j)
    if energy is None or energy <= 0 or total_tokens is None or total_tokens <= 0:
        return None
    return round(total_tokens / energy, 9)


def kwh_per_million_tokens(energy_j: float | None, total_tokens: int | None) -> float | None:
    energy = _finite(energy_j)
    if energy is None or total_tokens is None or total_tokens <= 0:
        return None
    return round(energy / (3.6 * total_tokens), 12)


def energy_per_correct_answer_j(total_energy_j: float | None, n_correct: int | None) -> float | None:
    """Energy per correct answer (ECPC); None when denominator is zero/missing."""
    energy = _finite(total_energy_j)
    if energy is None or n_correct is None or n_correct <= 0:
        return None
    return energy / n_correct
