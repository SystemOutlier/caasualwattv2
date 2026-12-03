"""Explicit exceptions for energy source providers."""


class EnergySourceUnavailable(RuntimeError):
    """Raised when an energy counter or backend cannot supply a trustworthy read."""
