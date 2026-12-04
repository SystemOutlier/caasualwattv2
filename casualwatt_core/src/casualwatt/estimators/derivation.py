"""Pure per-token and per-correct-answer derivations (no hidden zeros)."""
from __future__ import annotations

__all__ = [
    "energy_per_total_token_j",
    "energy_per_output_token_j",
    "energy_per_output_token_correct_responses_j",
    "tokens_per_joule",
    "kwh_per_million_tokens",
    "energy_per_correct_answer_j",
    "energy_delay_product_j_s",
    "energy_delay_squared_product_j_s2",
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


def energy_per_output_token_correct_responses_j(
    total_energy_correct_responses_j: float | None,
    output_tokens_correct_responses: int | None,
) -> float | None:
    """Energy per output token across verified correct responses (never hidden zero)."""
    energy = _finite(total_energy_correct_responses_j)
    if energy is None or output_tokens_correct_responses is None or output_tokens_correct_responses <= 0:
        return None
    return round(energy / output_tokens_correct_responses, 9)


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


def energy_delay_product_j_s(energy_j: float | None, duration_s: float | None) -> float | None:
    """Energy-Delay Product: EDP = E * dt [J*s]; None when inputs missing or duration <= 0."""
    energy = _finite(energy_j)
    duration = _finite(duration_s)
    if energy is None or duration is None or duration <= 0:
        return None
    return round(energy * duration, 9)


def energy_delay_squared_product_j_s2(energy_j: float | None, duration_s: float | None) -> float | None:
    """Energy-Delay Squared Product: ED2P = E * dt^2 [J*s^2]; None when inputs missing or duration <= 0."""
    energy = _finite(energy_j)
    duration = _finite(duration_s)
    if energy is None or duration is None or duration <= 0:
        return None
    return round(energy * duration * duration, 9)

