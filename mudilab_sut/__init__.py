"""MUDILab Black-Box System Under Test (SUT) package.

Architectural boundary:
- Completely isolated from `casualwatt_core`.
- Invoked exclusively as an external black-box workload measured by CasualWatt.
"""
from __future__ import annotations

__all__ = ["fixed_core", "strategies"]
