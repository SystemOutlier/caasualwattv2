"""GPU board-level energy backends & v2 adapters (NVIDIA NVML, AMD SMI, hwmon, ADL, DCGM).

Fixes the unit scale cleanly:
- NvidiaNVMLEnergySource: nvmlDeviceGetTotalEnergyConsumption in mJ -> 1e-3 J
- AmdSmiEnergySource: amdsmi_get_energy_count * resolution in uJ -> 1e-6 J
- AmdgpuHwmonEnergySource: instantaneous uW trapezoidal integral -> J
Board-level energy is distinct from cpu_package and never summed on overlapping APUs.
"""
from __future__ import annotations

from datetime import datetime, timezone
from math import isfinite
from threading import Event, Lock, Thread
from time import monotonic
from typing import Callable, Optional

from ..domain import CapabilityDescriptor, EnergyReading
from ..ports import EnergySource
from .errors import EnergySourceUnavailable


class NvmlMonitorBackend:
    """Lazy NVIDIA NVML board energy counter backend (native mJ)."""

    backend = "nvml"

    def __init__(self, index: Optional[int] = 0) -> None:
        self.available = False
        self.energy_counter = False
        self.index = index
        self.name: Optional[str] = None
        self._uuid: Optional[str] = None
        self.error: Optional[str] = None
        self.energy_counter_reason: Optional[str] = None
        self._handle = None
        try:
            try:
                import nvidia_ml_py as pynvml  # type: ignore
            except ImportError:
                import pynvml  # type: ignore

            pynvml.nvmlInit()
            count = int(pynvml.nvmlDeviceGetCount())
            if count <= 0:
                self.error = "no NVML GPU detected"
                return
            idx = 0 if index is None else int(index)
            if idx < 0 or idx >= count:
                self.error = f"GPU index {idx} out of range (0..{count - 1})"
                return
            self.index = idx
            self._handle = pynvml.nvmlDeviceGetHandleByIndex(idx)
            raw_name = pynvml.nvmlDeviceGetName(self._handle)
            self.name = raw_name.decode("utf-8", "replace") if isinstance(raw_name, bytes) else str(raw_name)
            try:
                raw_uuid = pynvml.nvmlDeviceGetUUID(self._handle)
                self._uuid = raw_uuid.decode("utf-8", "replace") if isinstance(raw_uuid, bytes) else str(raw_uuid)
            except Exception:
                self._uuid = None
            self.available = True
            fn = getattr(pynvml, "nvmlDeviceGetTotalEnergyConsumption", None)
            if fn is None:
                self.energy_counter_reason = "nvml lacks nvmlDeviceGetTotalEnergyConsumption"
            else:
                fn(self._handle)
                self.energy_counter = True
        except Exception as exc:
            self.error = f"{type(exc).__name__}: {exc}"
            self.energy_counter_reason = self.error

    def read_energy(self):
        if not (self.available and self.energy_counter):
            return None, None
        try:
            try:
                import nvidia_ml_py as pynvml  # type: ignore
            except ImportError:
                import pynvml  # type: ignore

            return float(pynvml.nvmlDeviceGetTotalEnergyConsumption(self._handle)), None
        except Exception:
            return None, None

    def read_power_mw(self) -> float | None:
        """Read 1s sliding-window power draw in mW (used only as sub-second/legacy fallback)."""
        if not self.available:
            return None
        try:
            try:
                import nvidia_ml_py as pynvml  # type: ignore
            except ImportError:
                import pynvml  # type: ignore

            return float(pynvml.nvmlDeviceGetPowerUsage(self._handle))
        except Exception:
            return None

    def shutdown(self) -> None:
        try:
            try:
                import nvidia_ml_py as pynvml  # type: ignore
            except ImportError:
                import pynvml  # type: ignore

            pynvml.nvmlShutdown()
        except Exception:
            pass


class AmdSmiMonitorBackend:
    """Lazy AMD SMI board energy counter backend (native microjoules uJ)."""

    backend = "amdsmi"

    def __init__(self, index: Optional[int] = 0) -> None:
        self.available = False
        self.energy_counter = False
        self.index = index
        self.name: Optional[str] = None
        self._uuid: Optional[str] = None
        self.error: Optional[str] = None
        self.energy_counter_reason: Optional[str] = None
        self._handle = None
        self._resolution_uj = 0.0
        try:
            import amdsmi

            amdsmi.amdsmi_init()
            handles = list(amdsmi.amdsmi_get_processor_handles() or [])
            if not handles:
                self.error = "no AMD SMI GPU detected"
                return
            idx = 0 if index is None else int(index)
            if idx < 0 or idx >= len(handles):
                self.error = f"GPU index {idx} out of range"
                return
            self.index = idx
            self._handle = handles[idx]
            try:
                info = amdsmi.amdsmi_get_gpu_asic_info(self._handle) or {}
                self.name = info.get("market_name")
            except Exception:
                pass
            self.available = True
            ec = amdsmi.amdsmi_get_energy_count(self._handle) or {}
            res = float(ec.get("counter_resolution") or 0.0)
            if res > 0.0 and ec.get("energy_accumulator") is not None:
                self._resolution_uj = res
                self.energy_counter = True
            else:
                self.energy_counter_reason = "counter resolution unavailable"
        except Exception as exc:
            self.error = f"{type(exc).__name__}: {exc}"
            self.energy_counter_reason = self.error

    def read_energy(self):
        """Return cumulative energy in microjoules (uJ) and optional device timestamp."""
        if not (self.available and self.energy_counter):
            return None, None
        try:
            import amdsmi

            ec = amdsmi.amdsmi_get_energy_count(self._handle) or {}
            acc = float(ec.get("energy_accumulator"))
            ts = ec.get("timestamp")
            # Raw microjoules (1e-6 J) matching AmdSmiEnergySource._j_per_unit = 1e-6
            return acc * self._resolution_uj, int(ts) if ts is not None else None
        except Exception:
            return None, None

    def shutdown(self) -> None:
        try:
            import amdsmi

            amdsmi.amdsmi_shut_down()
        except Exception:
            pass


class _GpuBoardEnergySource(EnergySource):
    method = "gpu-energy"
    domain = "gpu_board"
    _j_per_unit = 1.0
    _native_unit = "unknown"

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
        self._last_raw_value: float | None = None
        self._last_t: float | None = None
        self._last_device_ts: int | float | None = None
        self.sample_intervals_s: list[float] = []

    @property
    def available(self) -> bool:
        return bool(getattr(self._backend, "available", False) and getattr(self._backend, "energy_counter", False))

    def capabilities(self) -> CapabilityDescriptor:
        return CapabilityDescriptor(
            method=self.method,
            domain=self.domain,
            available=self.available,
            unit=self._native_unit,
            provenance=f"{self.method}; counter_id={self.counter_id}",
            limits=(
                "board-level energy, not per-process",
                "cumulative counter; delta between two reads",
                "do not use nvmlDeviceGetPowerUsage (<1s averaged) for sub-second intervals",
                "on APU/unified-memory SoCs, board energy overlaps with CPU package",
            ),
            reason=None if self.available else (
                getattr(self._backend, "energy_counter_reason", None)
                or getattr(self._backend, "error", None)
                or "energy counter unavailable"
            ),
        )

    @property
    def counter_id(self) -> str:
        index = getattr(self._backend, "index", None)
        name = getattr(self._backend, "name", None)
        uuid = getattr(self._backend, "_uuid", None) or getattr(self._backend, "uuid", None)
        if index is None:
            return f"{self.method}:identity-unavailable"
        return "|".join((self.method, f"index={index}", str(name or "unknown"), str(uuid or "no-uuid")))

    def read(self) -> EnergyReading:
        if not self.available:
            reason = (
                getattr(self._backend, "energy_counter_reason", None)
                or getattr(self._backend, "error", None)
                or "energy counter unavailable"
            )
            raise EnergySourceUnavailable(f"{self.method} source unavailable: {reason}")
        value, device_ts = self._backend.read_energy()
        if value is None:
            raise EnergySourceUnavailable(f"{self.method} counter read returned no value")
        raw = float(value)
        if not isfinite(raw) or raw < 0:
            raise EnergySourceUnavailable(f"{self.method} counter anomaly: invalid reading ({raw})")
        now = float(self._clock())
        if self._last_t is not None:
            dt = now - self._last_t
            if dt <= 0:
                raise EnergySourceUnavailable(f"{self.method} monotonic clock did not advance (dt={dt})")
            self.sample_intervals_s.append(dt)
        if device_ts is not None and self._last_device_ts is not None:
            if device_ts < self._last_device_ts:
                raise EnergySourceUnavailable(
                    f"{self.method} device timestamp regressed ({device_ts} < {self._last_device_ts})"
                )
            if (
                device_ts == self._last_device_ts
                and self._last_raw_value is not None
                and raw == self._last_raw_value
            ):
                raise EnergySourceUnavailable(
                    f"{self.method} stale/frozen counter reading (device_ts={device_ts}, raw={raw})"
                )
        if self._last_raw_value is not None and raw < self._last_raw_value:
            raise EnergySourceUnavailable(
                f"{self.method} counter reset or decreased ({raw} < {self._last_raw_value})"
            )
        self._last_raw_value = raw
        self._last_t = now
        if device_ts is not None:
            self._last_device_ts = device_ts
        return EnergyReading(
            value_j=raw * self._j_per_unit,
            monotonic_s=now,
            method=self.method,
            domain=self.domain,
            counter_id=self.counter_id,
            uncertainty_j=None,
            raw_value=raw,
            raw_unit=self._native_unit,
            backend_version=f"{self.method}/2",
            wall_time_utc=self._wall_clock(),
        )

    def close(self) -> None:
        shutdown = getattr(self._backend, "shutdown", None)
        if callable(shutdown):
            shutdown()
            return
        close = getattr(self._backend, "close", None)
        if callable(close):
            close()


def select_nvml_measurement_mode(
    *,
    expected_window_s: float | None,
    energy_counter_available: bool,
    power_sampler_available: bool,
) -> str:
    """Choose cumulative mJ counter for >=1.0s windows; power integral only for <1.0s or missing counter."""
    if energy_counter_available and (expected_window_s is None or expected_window_s >= 1.0):
        return "nvml_cumulative_mj"
    if power_sampler_available:
        if expected_window_s is not None and expected_window_s < 1.0:
            return "nvml_power_trapezoidal_subsecond"
        return "nvml_power_trapezoidal_fallback"
    return "unavailable"


class NvidiaNVMLEnergySource(_GpuBoardEnergySource):
    method = "nvml-energy"
    domain = "gpu_board"
    _j_per_unit = 1e-3
    _native_unit = "mJ"


class NvmlWindowedEnergySource(EnergySource):
    """NVIDIA GPU source obeying the >=1s cumulative counter vs <1s power-integral rule."""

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
        self._cumulative = NvidiaNVMLEnergySource(backend, clock=clock, wall_clock=self._wall_clock)
        self._lock = Lock()
        self._stop_event = Event()
        self._sampler_thread: Thread | None = None

    @property
    def selected_mode(self) -> str:
        has_power = callable(getattr(self._backend, "read_power_mw", None)) and bool(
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
            return "nvml-energy"
        if mode.startswith("nvml_power_trapezoidal"):
            return "nvml-power-integral"
        return "nvml-unavailable"

    @property
    def available(self) -> bool:
        return self.selected_mode != "unavailable"

    @property
    def counter_id(self) -> str:
        return self._cumulative.counter_id

    def capabilities(self) -> CapabilityDescriptor:
        mode = self.selected_mode
        return CapabilityDescriptor(
            method=self.method,
            domain=self.domain,
            available=self.available,
            unit="mJ" if mode == "nvml_cumulative_mj" else ("mW" if self.available else "unknown"),
            provenance=f"{self.method}; mode={mode}; counter_id={self.counter_id}",
            limits=(
                "prioritizes nvmlDeviceGetTotalEnergyConsumption for windows >= 1.0s",
                "falls back to nvmlDeviceGetPowerUsage integral only for <1.0s windows or legacy GPUs",
            ),
            reason=None if self.available else (
                getattr(self._backend, "energy_counter_reason", None)
                or getattr(self._backend, "error", None)
                or "nvml unavailable"
            ),
        )

    def _ensure_background_sampler(self) -> None:
        if self._clock is not monotonic:
            return
        if self._sampler_thread is not None or self._stop_event.is_set():
            return

        def _loop() -> None:
            while not self._stop_event.wait(0.15):
                try:
                    self._sample_power_step(allow_same_tick=True)
                except Exception:
                    pass

        self._sampler_thread = Thread(target=_loop, name="casualwatt-nvml-power-sampler", daemon=True)
        self._sampler_thread.start()

    def _sample_power_step(self, *, allow_same_tick: bool) -> float:
        mw_fn = getattr(self._backend, "read_power_mw", None)
        mw = mw_fn() if callable(mw_fn) else None
        if mw is None:
            raise EnergySourceUnavailable(f"{self.method}: nvml power draw unavailable")
        raw_mw = float(mw)
        if not isfinite(raw_mw) or raw_mw < 0:
            raise EnergySourceUnavailable(f"{self.method}: invalid nvml power reading ({raw_mw})")
        with self._lock:
            now = float(self._clock())
            power_w = raw_mw / 1000.0
            if self._last_t is not None and self._last_power_w is not None:
                dt = now - self._last_t
                if dt < 0 or (dt == 0 and not allow_same_tick):
                    raise EnergySourceUnavailable(f"{self.method}: monotonic clock did not advance (dt={dt})")
                if dt > 0:
                    self._energy_j += (self._last_power_w + power_w) / 2.0 * dt
            if self._last_t is None or now > self._last_t:
                self._last_power_w, self._last_t = power_w, now
            return raw_mw

    def read(self) -> EnergyReading:
        mode = self.selected_mode
        if mode == "nvml_cumulative_mj":
            return self._cumulative.read()
        if mode.startswith("nvml_power_trapezoidal"):
            raw_mw = self._sample_power_step(allow_same_tick=self._clock is monotonic)
            self._ensure_background_sampler()
            with self._lock:
                energy_j = self._energy_j
                now = float(self._last_t) if self._last_t is not None else float(self._clock())
            return EnergyReading(
                value_j=energy_j,
                monotonic_s=now,
                method=self.method,
                domain=self.domain,
                counter_id=self.counter_id,
                uncertainty_j=None,
                raw_value=raw_mw,
                raw_unit="mW",
                backend_version=f"{self.method}/2",
                wall_time_utc=self._wall_clock(),
            )
        raise EnergySourceUnavailable(
            getattr(self._backend, "error", None)
            or getattr(self._backend, "energy_counter_reason", None)
            or "nvml unavailable"
        )

    def close(self) -> None:
        self._stop_event.set()
        if self._sampler_thread is not None and self._sampler_thread.is_alive():
            self._sampler_thread.join(timeout=0.5)
        self._cumulative.close()


class AmdSmiEnergySource(_GpuBoardEnergySource):
    method = "amdsmi-energy"
    domain = "gpu_board"
    _j_per_unit = 1e-6
    _native_unit = "uJ"


class AmdgpuHwmonEnergySource(EnergySource):
    """Integrate AMDGPU hwmon sampled power (uW) into cumulative energy (J)."""

    method = "amdgpu-power-integral"
    domain = "gpu_board"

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
        self._energy_j = 0.0
        self._last_power_w: float | None = None
        self._last_t: float | None = None

    @property
    def available(self) -> bool:
        return bool(getattr(self._backend, "available", False))

    def capabilities(self) -> CapabilityDescriptor:
        return CapabilityDescriptor(
            method=self.method,
            domain=self.domain,
            available=self.available,
            unit="uW",
            provenance=f"{self.method}; counter_id={self.counter_id}",
            limits=(
                "power integral (not a hardware counter)",
                "board/SoC-level; on APU SoC power may include CPU+GPU",
            ),
            reason=None if self.available else (getattr(self._backend, "error", None) or "hwmon unavailable"),
        )

    @property
    def counter_id(self) -> str:
        index = getattr(self._backend, "index", None)
        path = getattr(self._backend, "hwmon_path", None) or getattr(self._backend, "path", None)
        return "|".join((self.method, f"index={index}", str(path or "unknown")))

    def _read_power_w(self) -> float | None:
        raw = getattr(self._backend, "read_power_uw", None)
        if callable(raw):
            value = raw()
            return None if value is None else float(value) / 1e6
        read = getattr(self._backend, "read", None)
        if callable(read):
            value, _ = read()
            return None if value is None else float(value)
        return None

    def read(self) -> EnergyReading:
        if not self.available:
            raise EnergySourceUnavailable(
                f"{self.method} unavailable: {getattr(self._backend, 'error', None) or 'no hwmon'}"
            )
        power_w = self._read_power_w()
        now = float(self._clock())
        if power_w is None or not isfinite(power_w) or power_w < 0:
            raise EnergySourceUnavailable(f"{self.method}: power sample unavailable or negative")
        if self._last_t is not None and self._last_power_w is not None:
            dt = now - self._last_t
            if dt <= 0:
                raise EnergySourceUnavailable(f"{self.method}: monotonic clock did not advance (dt={dt})")
            self._energy_j += (self._last_power_w + power_w) / 2.0 * dt
        self._last_power_w, self._last_t = power_w, now
        return EnergyReading(
            value_j=self._energy_j,
            monotonic_s=now,
            method=self.method,
            domain=self.domain,
            counter_id=self.counter_id,
            uncertainty_j=None,
            raw_value=power_w * 1e6,
            raw_unit="uW",
            backend_version=f"{self.method}/2",
            wall_time_utc=self._wall_clock(),
        )


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")
