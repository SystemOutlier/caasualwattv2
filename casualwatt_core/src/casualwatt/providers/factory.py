"""Lazy, explicit platform adapter factory and cross-domain capability prober."""
from __future__ import annotations

from platform import system
from time import monotonic
from typing import Callable

from ..domain import CapabilityDescriptor, build_capability_matrix
from ..ports import EnergySource
from .gpu import (
    AmdgpuHwmonEnergySource,
    AmdSmiEnergySource,
    AmdSmiMonitorBackend,
    NvidiaNVMLEnergySource,
    NvmlMonitorBackend,
    NvmlWindowedEnergySource,
)
from .gpu_secondary import (
    AmdgpuHwmonBackend,
    NvidiaDcgmBackend,
    NvidiaDcgmEnergySource,
    WindowsAdlBackend,
    WindowsAdlEnergySource,
)
from .linux_rapl import LinuxRAPLEnergySource, RAPLBackend
from .windows_emi import EMICounterBackend, WindowsEMIEnergySource


class UnsupportedEnergyPlatform(RuntimeError):
    """No primary host counter adapter is defined for the requested OS."""


def create_energy_source(
    *,
    platform_name: str | None = None,
    windows_backend_factory: Callable[[], object] | None = None,
    linux_backend_factory: Callable[[], object] | None = None,
    allow_gpu_fallback: bool = False,
    prefer_gpu_nvml: bool = False,
    gpu_index: int = 0,
    expected_window_s: float | None = 1.0,
    clock: Callable[[], float] = monotonic,
) -> EnergySource:
    """Create the primary platform energy source (lazy & injectable).

    Fail-closed domain policy: NEVER silently switch measurement domain from ``cpu_package``
    to ``gpu_board`` unless the caller explicitly sets ``allow_gpu_fallback=True`` or
    ``prefer_gpu_nvml=True``.
    """
    if prefer_gpu_nvml:
        gpu_backend = NvmlMonitorBackend(index=int(gpu_index))
        return NvmlWindowedEnergySource(
            gpu_backend,
            expected_window_s=expected_window_s,
            clock=clock,
        )
    os_name = (platform_name or system()).strip().casefold()
    if os_name == "windows":
        factory = windows_backend_factory or (lambda: EMICounterBackend(auto_open=True))
        return WindowsEMIEnergySource(factory(), clock=clock)
    if os_name == "linux":
        factory = linux_backend_factory or RAPLBackend
        cpu_source = LinuxRAPLEnergySource(factory(), clock=clock)
        if cpu_source.available or not allow_gpu_fallback:
            return cpu_source
        # Explicit opt-in fallback to NVIDIA GPU NVML when CPU RAPL is unavailable (e.g. cloud GPU VM)
        try:
            gpu_backend = NvmlMonitorBackend(index=int(gpu_index))
            if gpu_backend.available:
                return NvmlWindowedEnergySource(
                    gpu_backend,
                    expected_window_s=expected_window_s,
                    clock=clock,
                )
        except Exception:
            pass
        return cpu_source
    raise UnsupportedEnergyPlatform(
        f"No primary energy counter adapter configured for OS '{platform_name or os_name}'"
    )


def probe_capabilities(
    *,
    platform_name: str | None = None,
    gpu_index: int = 0,
    expected_window_s: float | None = 1.0,
) -> dict[str, CapabilityDescriptor]:
    """Probe CPU and GPU providers cleanly without throwing on unavailable hardware."""
    os_name = (platform_name or system()).strip().casefold()
    idx = int(gpu_index)
    providers: dict[str, object] = {}

    if os_name == "windows":
        providers["cpu_package"] = WindowsEMIEnergySource(EMICounterBackend(auto_open=True))
    elif os_name == "linux":
        providers["cpu_package"] = LinuxRAPLEnergySource(RAPLBackend())
    else:
        providers["cpu_package"] = _UnavailableProvider(
            method="unavailable",
            domain="cpu_package",
            reason=f"no_native_cpu_package_counter_on_{os_name}",
        )

    providers["gpu_nvidia"] = NvmlWindowedEnergySource(
        NvmlMonitorBackend(index=idx), expected_window_s=expected_window_s
    )
    providers["gpu_nvidia_dcgm"] = NvidiaDcgmEnergySource(
        NvidiaDcgmBackend(gpu_id=idx), expected_window_s=expected_window_s
    )
    providers["gpu_amd"] = AmdSmiEnergySource(AmdSmiMonitorBackend(index=idx))
    providers["gpu_amd_hwmon"] = AmdgpuHwmonEnergySource(AmdgpuHwmonBackend(index=idx))
    providers["gpu_amd_adl"] = WindowsAdlEnergySource(WindowsAdlBackend(adapter_index=idx))

    return build_capability_matrix(providers)


class _UnavailableProvider:
    def __init__(self, *, method: str, domain: str, reason: str) -> None:
        self.method = method
        self.domain = domain
        self.available = False
        self._reason = reason

    def capabilities(self) -> CapabilityDescriptor:
        return CapabilityDescriptor(
            method=self.method,
            domain=self.domain,
            available=False,
            provenance="platform_probe",
            reason=self._reason,
        )
