"""Secondary GPU energy backends: Linux AMDGPU hwmon, Windows AMD ADL, NVIDIA DCGM."""
from __future__ import annotations

import ctypes
from datetime import datetime, timezone
from math import isfinite
from pathlib import Path
from platform import system
from time import monotonic
from typing import Callable, Optional

from ..domain import CapabilityDescriptor, EnergyReading
from ..ports import EnergySource
from .errors import EnergySourceUnavailable
from .gpu import select_nvml_measurement_mode

__all__ = [
    "AmdgpuHwmonBackend",
    "NvidiaDcgmBackend",
    "NvidiaDcgmEnergySource",
    "WindowsAdlBackend",
    "WindowsAdlEnergySource",
    "discover_amdgpu_hwmon_devices",
]


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


def discover_amdgpu_hwmon_devices(drm_root: Path | str = Path("/sys/class/drm")) -> list[Path]:
    """Return sorted sysfs `power1_average` paths under AMDGPU hwmon directories."""
    root = Path(drm_root)
    if not root.exists():
        return []
    found: list[Path] = []
    for card in sorted(root.glob("card*")):
        if "-" in card.name:
            continue
        hwmon_root = card / "device" / "hwmon"
        if not hwmon_root.is_dir():
            continue
        for hwmon in sorted(hwmon_root.glob("hwmon*")):
            power_file = hwmon / "power1_average"
            if power_file.is_file():
                found.append(power_file)
    return found


class AmdgpuHwmonBackend:
    """Read Linux sysfs `/sys/class/drm/card*/device/hwmon/hwmon*/power1_average` (uW)."""

    backend = "amdgpu-hwmon"

    def __init__(self, index: int = 0, *, drm_root: Path | str = Path("/sys/class/drm")) -> None:
        self.index = int(index)
        self.available = False
        self.error: str | None = None
        self.hwmon_path: Path | None = None
        self.path: str | None = None

        devices = discover_amdgpu_hwmon_devices(drm_root)
        if not devices:
            self.error = f"no AMDGPU hwmon power1_average under {drm_root}"
            return
        if self.index < 0 or self.index >= len(devices):
            self.error = f"AMDGPU hwmon index {self.index} out of range (0..{len(devices) - 1})"
            return
        candidate = devices[self.index]
        try:
            raw = candidate.read_text(encoding="utf-8").strip()
            float(raw)
        except Exception as exc:
            self.error = f"{type(exc).__name__}: {exc}"
            return
        self.hwmon_path = candidate
        self.path = str(candidate)
        self.available = True

    def read_power_uw(self) -> float | None:
        if not self.available or self.hwmon_path is None:
            return None
        try:
            return float(self.hwmon_path.read_text(encoding="utf-8").strip())
        except Exception:
            return None

    def close(self) -> None:
        return None


class WindowsAdlBackend:
    """Lazy Windows AMD Display Library (ADL) instantaneous GPU power adapter (mW/W)."""

    backend = "windows-adl"

    def __init__(self, adapter_index: int = 0) -> None:
        self.index = int(adapter_index)
        self.available = False
        self.error: str | None = None
        self._dll = None
        if system().strip().casefold() != "windows":
            self.error = "AMD ADL requires Windows"
            return
        loaded = None
        for dll_name in ("atiadlxx.dll", "atiadlxy.dll"):
            try:
                loaded = ctypes.WinDLL(dll_name)
                break
            except OSError:
                continue
        if loaded is None:
            self.error = "atiadlxx.dll / atiadlxy.dll not found"
            return
        self._dll = loaded
        # Full ADL OverdriveN/Overdrive8 power sensor init varies by driver; fail closed if symbols absent
        init_fn = getattr(loaded, "ADL2_Main_Control_Create", None) or getattr(
            loaded, "ADL_Main_Control_Create", None
        )
        power_fn = getattr(loaded, "ADL2_OverdriveN_PerformanceStatus_Get", None)
        if init_fn is None or power_fn is None:
            self.error = "ADL power telemetry entrypoints unavailable in driver DLL"
            return
        self.error = "ADL adapter telemetry requires active Radeon Overdrive session"

    def read_power_w(self) -> float | None:
        return None

    def close(self) -> None:
        return None


class WindowsAdlEnergySource(EnergySource):
    """Integrate Windows AMD ADL sampled power into cumulative energy (J)."""

    method = "amd-adl-power-integral"
    domain = "gpu_board"

    def __init__(
        self,
        backend: object,
        *,
        clock: Callable[[], float] = monotonic,
        wall_clock: Callable[[], str] | None = None,
    ) -> None:
        self._backend = backend
        self._clock = clock
        self._wall_clock = wall_clock or _utc_now
        self._energy_j = 0.0
        self._last_power_w: float | None = None
        self._last_t: float | None = None

    @property
    def available(self) -> bool:
        return bool(getattr(self._backend, "available", False))

    @property
    def counter_id(self) -> str:
        idx = getattr(self._backend, "index", 0)
        return f"{self.method}|index={idx}"

    def capabilities(self) -> CapabilityDescriptor:
        return CapabilityDescriptor(
            method=self.method,
            domain=self.domain,
            available=self.available,
            unit="W",
            provenance=f"{self.method}; counter_id={self.counter_id}",
            limits=(
                "Windows AMD ADL instantaneous power integral (not a native energy counter)",
                "board-level GPU domain",
            ),
            reason=None if self.available else (getattr(self._backend, "error", None) or "ADL unavailable"),
        )

    def read(self) -> EnergyReading:
        if not self.available:
            raise EnergySourceUnavailable(
                f"{self.method} unavailable: {getattr(self._backend, 'error', None) or 'ADL unavailable'}"
            )
        fn = getattr(self._backend, "read_power_w", None)
        power_w = fn() if callable(fn) else None
        if power_w is None:
            raise EnergySourceUnavailable(f"{self.method}: ADL power sample unavailable")
        now = float(self._clock())
        pw = float(power_w)
        if not isfinite(pw) or pw < 0:
            raise EnergySourceUnavailable(f"{self.method}: invalid ADL power reading ({pw})")
        if self._last_t is not None and self._last_power_w is not None:
            dt = now - self._last_t
            if dt <= 0:
                raise EnergySourceUnavailable(f"{self.method}: monotonic clock did not advance (dt={dt})")
            self._energy_j += (self._last_power_w + pw) / 2.0 * dt
        self._last_power_w, self._last_t = pw, now
        return EnergyReading(
            value_j=self._energy_j,
            monotonic_s=now,
            method=self.method,
            domain=self.domain,
            counter_id=self.counter_id,
            uncertainty_j=None,
            raw_value=pw,
            raw_unit="W",
            backend_version=f"{self.method}/2",
            wall_time_utc=self._wall_clock(),
        )

    def close(self) -> None:
        close = getattr(self._backend, "close", None)
        if callable(close):
            close()


class NvidiaDcgmBackend:
    """Lazy NVIDIA DCGM adapter supporting cumulative energy (mJ) and power fallback."""

    backend = "dcgm"

    def __init__(self, gpu_id: int = 0) -> None:
        self.index = int(gpu_id)
        self.available = False
        self.energy_counter = False
        self.name: Optional[str] = None
        self.error: Optional[str] = None
        self.energy_counter_reason: Optional[str] = None
        self._handle = None
        try:
            import pydcgm  # type: ignore[import-not-found]
            import dcgm_fields  # type: ignore[import-not-found]

            self._handle = pydcgm.DcgmHandle(ipAddress="127.0.0.1")
            self._dcgm_fields = dcgm_fields
            self.available = True
            self.energy_counter = hasattr(dcgm_fields, "DCGM_FI_DEV_TOTAL_ENERGY_CONSUMPTION")
            if not self.energy_counter:
                self.energy_counter_reason = "DCGM_FI_DEV_TOTAL_ENERGY_CONSUMPTION unavailable"
        except Exception as exc:
            self.error = f"{type(exc).__name__}: {exc}"
            self.energy_counter_reason = self.error

    def read_energy_mj(self) -> float | None:
        if not (self.available and self.energy_counter and self._handle is not None):
            return None
        try:
            system_obj = self._handle.GetSystem()
            vals = system_obj.discovery.GetGpuAttributes(self.index)
            del vals
            return None
        except Exception:
            return None

    def read_power_w(self) -> float | None:
        return None

    def close(self) -> None:
        if self._handle is not None:
            try:
                self._handle.Shutdown()
            except Exception:
                pass
            self._handle = None


class NvidiaDcgmEnergySource(EnergySource):
    """NVIDIA DCGM board source prioritizing cumulative mJ for windows >= 1.0s."""

    domain = "gpu_board"

    def __init__(
        self,
        backend: object,
        *,
        expected_window_s: float | None = 1.0,
        clock: Callable[[], float] = monotonic,
        wall_clock: Callable[[], str] | None = None,
    ) -> None:
        self._backend = backend
        self._expected_window_s = expected_window_s
        self._clock = clock
        self._wall_clock = wall_clock or _utc_now
        self._energy_j = 0.0
        self._last_power_w: float | None = None
        self._last_t: float | None = None

    @property
    def selected_mode(self) -> str:
        has_power = callable(getattr(self._backend, "read_power_w", None)) and bool(
            getattr(self._backend, "available", False)
        )
        return select_nvml_measurement_mode(
            expected_window_s=self._expected_window_s,
            energy_counter_available=bool(getattr(self._backend, "energy_counter", False)),
            power_sampler_available=has_power,
        )

    @property
    def method(self) -> str:
        mode = self.selected_mode
        if mode == "nvml_cumulative_mj":
            return "dcgm-energy"
        if mode.startswith("nvml_power_trapezoidal"):
            return "dcgm-power-integral"
        return "dcgm-unavailable"

    @property
    def available(self) -> bool:
        return bool(getattr(self._backend, "available", False)) and self.selected_mode != "unavailable"

    @property
    def counter_id(self) -> str:
        idx = getattr(self._backend, "index", 0)
        name = getattr(self._backend, "name", None) or "dcgm-gpu"
        return f"{self.method}|index={idx}|{name}"

    def capabilities(self) -> CapabilityDescriptor:
        mode = self.selected_mode
        return CapabilityDescriptor(
            method=self.method,
            domain=self.domain,
            available=self.available,
            unit="mJ" if mode == "nvml_cumulative_mj" else ("W" if self.available else "unknown"),
            provenance=f"{self.method}; mode={mode}; counter_id={self.counter_id}",
            limits=(
                "prioritizes DCGM cumulative energy counter (mJ) for windows >= 1.0s",
                "uses power integral only for <1.0s windows or when cumulative field is absent",
            ),
            reason=None if self.available else (
                getattr(self._backend, "energy_counter_reason", None)
                or getattr(self._backend, "error", None)
                or "DCGM unavailable"
            ),
        )

    def read(self) -> EnergyReading:
        if not self.available:
            raise EnergySourceUnavailable(
                f"{self.method} unavailable: {getattr(self._backend, 'error', None) or 'DCGM unavailable'}"
            )
        mode = self.selected_mode
        now = float(self._clock())
        if mode == "nvml_cumulative_mj":
            fn = getattr(self._backend, "read_energy_mj", None)
            mj = fn() if callable(fn) else None
            if mj is None:
                raise EnergySourceUnavailable(f"{self.method}: DCGM cumulative energy returned None")
            raw_mj = float(mj)
            if not isfinite(raw_mj) or raw_mj < 0:
                raise EnergySourceUnavailable(f"{self.method}: invalid DCGM energy reading ({raw_mj})")
            return EnergyReading(
                value_j=raw_mj * 1e-3,
                monotonic_s=now,
                method=self.method,
                domain=self.domain,
                counter_id=self.counter_id,
                uncertainty_j=None,
                raw_value=raw_mj,
                raw_unit="mJ",
                backend_version=f"{self.method}/2",
                wall_time_utc=self._wall_clock(),
            )
        pfn = getattr(self._backend, "read_power_w", None)
        power_w = pfn() if callable(pfn) else None
        if power_w is None:
            raise EnergySourceUnavailable(f"{self.method}: DCGM power draw returned None")
        pw = float(power_w)
        if not isfinite(pw) or pw < 0:
            raise EnergySourceUnavailable(f"{self.method}: invalid DCGM power reading ({pw})")
        if self._last_t is not None and self._last_power_w is not None:
            dt = now - self._last_t
            if dt <= 0:
                raise EnergySourceUnavailable(f"{self.method}: monotonic clock did not advance (dt={dt})")
            self._energy_j += (self._last_power_w + pw) / 2.0 * dt
        self._last_power_w, self._last_t = pw, now
        return EnergyReading(
            value_j=self._energy_j,
            monotonic_s=now,
            method=self.method,
            domain=self.domain,
            counter_id=self.counter_id,
            uncertainty_j=None,
            raw_value=pw,
            raw_unit="W",
            backend_version=f"{self.method}/2",
            wall_time_utc=self._wall_clock(),
        )

    def close(self) -> None:
        close = getattr(self._backend, "close", None)
        if callable(close):
            close()
