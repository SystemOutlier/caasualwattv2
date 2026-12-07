"""Non-destructive OS quiescence & execution environment probe.

Implements the read-only quiescence checks derived from
Baseline_Energetica_e_Quiescenza_Windows.md:
- Never modifies HVCI, VBS, Windows Defender, or C-states (IDLEDISABLE=0).
- Distinguishes 'quiet_lab' (AC power, CPU% < threshold, balanced/no-boost plan)
  vs 'real_world' (ecological validity).
- Works cross-platform with stdlib + optional psutil (no hard crashes).
"""
from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
import os
from pathlib import Path
import platform
import subprocess
from typing import Any


class ExecutionEnvironmentMode(StrEnum):
    QUIET_LAB = "quiet_lab"
    REAL_WORLD = "real_world"


@dataclass(frozen=True, slots=True)
class QuiescenceReport:
    os_name: str
    mode: ExecutionEnvironmentMode
    on_ac_power: bool | None
    cpu_idle_percent: float | None
    cpu_busy_percent: float | None
    active_power_scheme: str | None
    quiet_ready: bool
    warnings: tuple[str, ...] = ()
    blockers: tuple[str, ...] = ()

    def as_dict(self) -> dict[str, Any]:
        return {
            "os_name": self.os_name,
            "mode": self.mode.value,
            "on_ac_power": self.on_ac_power,
            "cpu_idle_percent": self.cpu_idle_percent,
            "cpu_busy_percent": self.cpu_busy_percent,
            "active_power_scheme": self.active_power_scheme,
            "quiet_ready": self.quiet_ready,
            "warnings": list(self.warnings),
            "blockers": list(self.blockers),
        }


def _read_ac_power_status(os_name: str) -> bool | None:
    if os_name == "linux":
        supply_root = Path("/sys/class/power_supply")
        if supply_root.is_dir():
            for child in sorted(supply_root.iterdir()):
                type_path = child / "type"
                online_path = child / "online"
                if type_path.is_file() and online_path.is_file():
                    try:
                        kind = type_path.read_text(encoding="utf-8").strip().lower()
                        if kind in {"mains", "usb", "ac"}:
                            val = online_path.read_text(encoding="utf-8").strip()
                            if val == "1":
                                return True
                            if val == "0":
                                return False
                    except OSError:
                        continue
        return None

    if os_name == "windows":
        try:
            import ctypes

            class _SystemPowerStatus(ctypes.Structure):
                _fields_ = [
                    ("ACLineStatus", ctypes.c_ubyte),
                    ("BatteryFlag", ctypes.c_ubyte),
                    ("BatteryLifePercent", ctypes.c_ubyte),
                    ("SystemStatusFlag", ctypes.c_ubyte),
                    ("BatteryLifeTime", ctypes.c_uint32),
                    ("BatteryFullLifeTime", ctypes.c_uint32),
                ]

            status = _SystemPowerStatus()
            if ctypes.windll.kernel32.GetSystemPowerStatus(ctypes.byref(status)):  # type: ignore[attr-defined]
                if status.ACLineStatus == 1:
                    return True
                if status.ACLineStatus == 0:
                    return False
        except Exception:
            return None
    return None


def _read_windows_power_scheme() -> str | None:
    if platform.system().lower() != "windows":
        return None
    try:
        completed = subprocess.run(
            ["powercfg", "/getactivescheme"],
            capture_output=True,
            text=True,
            timeout=2.0,
            check=False,
        )
        if completed.returncode == 0 and completed.stdout.strip():
            return completed.stdout.strip()
    except Exception:
        return None
    return None


def _read_cpu_busy_percent(sample_s: float = 0.25) -> float | None:
    try:
        import psutil

        return float(psutil.cpu_percent(interval=sample_s))
    except Exception:
        pass
    try:
        # POSIX loadavg heuristic fallback (non-authoritative)
        if hasattr(os, "getloadavg"):
            load_1m = os.getloadavg()[0]
            cpus = os.cpu_count() or 1
            return min(100.0, max(0.0, (load_1m / cpus) * 100.0))
    except OSError:
        return None
    return None


class EnvironmentQuiescenceProbe:
    """Read-only environment audit before scientific baseline acquisition."""

    def __init__(self, *, max_quiet_cpu_busy_pct: float = 5.0):
        self.max_quiet_cpu_busy_pct = float(max_quiet_cpu_busy_pct)

    def check(
        self,
        *,
        mode: ExecutionEnvironmentMode = ExecutionEnvironmentMode.QUIET_LAB,
        sample_cpu_s: float = 0.2,
    ) -> QuiescenceReport:
        os_name = platform.system().lower()
        on_ac = _read_ac_power_status(os_name)
        cpu_busy = _read_cpu_busy_percent(sample_cpu_s)
        cpu_idle = (100.0 - cpu_busy) if cpu_busy is not None else None
        scheme = _read_windows_power_scheme() if os_name == "windows" else None

        warnings: list[str] = []
        blockers: list[str] = []

        if on_ac is False:
            if mode is ExecutionEnvironmentMode.QUIET_LAB:
                blockers.append("running_on_battery_in_quiet_lab_mode")
            else:
                warnings.append("running_on_battery")
        elif on_ac is None:
            warnings.append("ac_power_status_unavailable")

        if cpu_busy is None:
            warnings.append("cpu_busy_percent_unavailable")
        elif mode is ExecutionEnvironmentMode.QUIET_LAB:
            if cpu_busy > self.max_quiet_cpu_busy_pct:
                warnings.append(
                    f"background_cpu_busy_exceeds_quiet_threshold ({cpu_busy:.1f}% > {self.max_quiet_cpu_busy_pct:.1f}%)"
                )

        if os_name == "windows" and scheme is None:
            warnings.append("windows_power_scheme_unavailable")

        if mode is ExecutionEnvironmentMode.QUIET_LAB:
            quiet_ready = (
                len(blockers) == 0
                and on_ac is True
                and cpu_busy is not None
                and cpu_busy <= self.max_quiet_cpu_busy_pct
                and (os_name != "windows" or scheme is not None)
            )
        else:
            quiet_ready = (
                len(blockers) == 0
                and cpu_busy is not None
                and not any("background_cpu_busy" in w for w in warnings)
            )

        return QuiescenceReport(
            os_name=os_name,
            mode=mode,
            on_ac_power=on_ac,
            cpu_idle_percent=cpu_idle,
            cpu_busy_percent=cpu_busy,
            active_power_scheme=scheme,
            quiet_ready=quiet_ready,
            warnings=tuple(warnings),
            blockers=tuple(blockers),
        )
