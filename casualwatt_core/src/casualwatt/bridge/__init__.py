"""Optional local HTTP Sensor Bridge decoupling Python hardware telemetry from UI."""
from __future__ import annotations

from .http_server import BridgeCoordinator, BridgeServer, create_bridge_server

__all__ = [
    "BridgeCoordinator",
    "BridgeServer",
    "create_bridge_server",
]
