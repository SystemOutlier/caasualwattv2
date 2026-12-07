"""Linux Powercap RAPL backend and v2 cumulative counter adapter."""
from __future__ import annotations

from datetime import datetime, timezone
import os
from pathlib import Path
from time import monotonic
from typing import Callable, Dict, List, Optional

from ..domain import CapabilityDescriptor, EnergyReading
from ..ports import EnergySource
from .errors import EnergySourceUnavailable


class _Unreliable(Exception):
    pass


class _Zone:
    __slots__ = ("name", "path", "max_uj", "base_uj", "last_uj", "wraps", "last_t")

    def __init__(self, name: str, path: Path, max_uj: Optional[int], base_uj: int) -> None:
        self.name = name
        self.path = path
        self.max_uj = max_uj
        self.base_uj = base_uj
        self.last_uj = base_uj
        self.wraps = 0
        self.last_t = monotonic()


class RAPLBackend:
    """Linux powercap package energy reader (enumerates package-* zones without guessing)."""

    POWERCAP_ROOT = Path("/sys/class/powercap")
    PACKAGE_PREFIX = "package-"

    def __init__(self, root: Optional[Path] = None) -> None:
        self.method = "unavailable"
        self.available = False
        self.notes: List[str] = []
        self._root = Path(root) if root is not None else self.POWERCAP_ROOT
        self._zones: List[_Zone] = []
        self._skipped: List[str] = []
        zones = self._discover()
        if not zones:
            if self._skipped:
                self.notes.append(f"RAPL without package zone (found non-package: {', '.join(self._skipped)})")
            elif not self.notes:
                self.notes.append(f"RAPL inaccessible: no readable '{self.PACKAGE_PREFIX}*' under {self._root}")
            return
        self._zones = zones
        self.method = "rapl"
        self.available = True
        self.notes.append("RAPL active zones: " + ", ".join(z.name for z in zones))

    @staticmethod
    def _read_text(path: Path) -> Optional[str]:
        try:
            return path.read_text(encoding="utf-8").strip()
        except OSError:
            return None

    def _discover(self) -> List[_Zone]:
        try:
            entries = sorted(Path(self._root).iterdir())
        except OSError as exc:
            self.notes.append(f"RAPL root unreadable: {self._root} ({type(exc).__name__})")
            return []
        zones: List[_Zone] = []
        seen: Dict[str, str] = {}
        for entry in entries:
            try:
                if not entry.is_dir():
                    continue
            except OSError:
                continue
            energy = entry / "energy_uj"
            if not energy.exists() or not os.access(energy, os.R_OK):
                continue
            name = self._read_text(entry / "name") or entry.name
            if not name.startswith(self.PACKAGE_PREFIX):
                self._skipped.append(f"{name} ({entry.name})")
                continue
            if name in seen:
                continue
            try:
                base_uj = int(energy.read_text(encoding="utf-8").strip())
            except (OSError, ValueError):
                continue
            max_path = entry / "max_energy_range_uj"
            max_uj = None
            raw_max = self._read_text(max_path) if max_path.exists() else None
            if raw_max is not None:
                try:
                    parsed_max = int(raw_max)
                    if parsed_max > 0:
                        max_uj = parsed_max
                    else:
                        self.notes.append(f"RAPL zone {name}: ignored non-positive max_energy_range_uj={parsed_max}")
                except ValueError:
                    max_uj = None
            seen[name] = entry.name
            zones.append(_Zone(name, entry, max_uj, base_uj))
        return zones

    def _zone_cumulative_j(self, zone: _Zone) -> float:
        current = int((zone.path / "energy_uj").read_text(encoding="utf-8").strip())
        if current < 0:
            raise _Unreliable(f"counter {zone.name} reported negative uJ ({current})")
        if zone.max_uj is not None and current > zone.max_uj:
            raise _Unreliable(
                f"counter {zone.name} exceeded max_energy_range_uj ({current} > {zone.max_uj})"
            )
        now = monotonic()
        if current < zone.last_uj:
            if zone.max_uj is None:
                raise _Unreliable(f"counter {zone.name} wrapped without max_energy_range_uj")
            dt = max(now - zone.last_t, 1e-6)
            wrap_delta_j = ((zone.max_uj - zone.last_uj) + current) / 1e6
            if zone.last_uj < 0.5 * zone.max_uj and (wrap_delta_j / dt) > 5000.0:
                raise _Unreliable(
                    f"counter {zone.name} decreased implausibly ({zone.last_uj} -> {current} uJ, "
                    f"max={zone.max_uj} uJ in {dt:.4f}s); likely counter reset rather than wraparound"
                )
            zone.wraps += 1
        zone.last_uj = current
        zone.last_t = now
        total_uj = zone.wraps * (zone.max_uj or 0) + (current - zone.base_uj)
        return total_uj / 1e6

    def read_cumulative_energy_j(self) -> Optional[float]:
        if not self.available:
            return None
        try:
            return sum(self._zone_cumulative_j(z) for z in self._zones)
        except (_Unreliable, OSError, ValueError) as exc:
            self.notes.append(f"RAPL read failed: {exc}")
            return None

    def diagnose(self) -> dict:
        maxes = [z.max_uj for z in self._zones if z.max_uj is not None]
        return {
            "available": self.available,
            "method": self.method,
            "path": str(self._root),
            "max_energy_uj": max(maxes) if maxes else None,
            "wrap_count": sum(z.wraps for z in self._zones),
            "zones": [
                {"name": z.name, "path": str(z.path), "max_energy_uj": z.max_uj, "wraps": z.wraps}
                for z in self._zones
            ],
            "skipped_non_package_zones": list(self._skipped),
            "zone_nesting_policy": "Only package-* zones aggregated; core/uncore/psys excluded to prevent double counting; dram tracked separately.",
            "notes": list(self.notes),
        }


class LinuxRAPLEnergySource(EnergySource):
    """Wrap RAPLBackend as an architecture-v2 cumulative EnergySource."""

    method = "rapl"
    domain = "cpu_package"

    def __init__(
        self,
        backend: object,
        *,
        clock: Callable[[], float] = monotonic,
        wall_clock: Callable[[], str] | None = None,
    ):
        self._backend = backend
        self._clock = clock
        self._wall_clock = wall_clock or _utc_now

    @property
    def available(self) -> bool:
        return bool(getattr(self._backend, "available", False))

    def capabilities(self) -> CapabilityDescriptor:
        return CapabilityDescriptor(
            method=self.method,
            domain=self.domain,
            available=self.available,
            unit="uJ",
            provenance=f"rapl-powercap/2; counter_id={self.counter_id}",
            limits=(
                "cumulative counter in microjoules; requires >= 10ms polling interval",
                "package/zone-level, not per-process",
                "AMD Zen lacks DRAM domain and operand sensitivity",
            ),
            reason=None if self.available else ("; ".join(getattr(self._backend, "notes", [])[-3:]) or "backend unavailable"),
        )

    @property
    def counter_id(self) -> str:
        diagnose = getattr(self._backend, "diagnose", None)
        if not callable(diagnose):
            return "rapl:identity-unavailable"
        try:
            diagnostic = diagnose()
            zones = diagnostic.get("zones")
            root = diagnostic.get("path")
            if not zones or not root:
                return "rapl:identity-unavailable"
            zone_keys = sorted(f"{z.get('name')}@{z.get('path')}#max={z.get('max_energy_uj')}" for z in zones)
            return "rapl-powercap-v2|" + str(root) + "|" + "|".join(zone_keys)
        except (AttributeError, TypeError, ValueError):
            return "rapl:identity-unavailable"

    def read(self) -> EnergyReading:
        if not self.available:
            reason = "; ".join(getattr(self._backend, "notes", [])[-3:]) or "backend unavailable"
            raise EnergySourceUnavailable(f"Linux RAPL source unavailable: {reason}")
        identity = self.counter_id
        if identity == "rapl:identity-unavailable":
            raise EnergySourceUnavailable("Linux RAPL identity unavailable")
        cumulative_j = self._backend.read_cumulative_energy_j()
        if cumulative_j is None:
            reason = "; ".join(getattr(self._backend, "notes", [])[-3:]) or "counter read failed"
            raise EnergySourceUnavailable(f"Linux RAPL counter read failed: {reason}")
        return EnergyReading(
            value_j=cumulative_j,
            monotonic_s=self._clock(),
            method=self.method,
            domain=self.domain,
            counter_id=identity,
            uncertainty_j=None,
            raw_value=cumulative_j * 1e6,
            raw_unit="uJ",
            backend_version="rapl-powercap/2",
            wall_time_utc=self._wall_clock(),
        )

    def close(self) -> None:
        close = getattr(self._backend, "close", None)
        if callable(close):
            close()


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")
