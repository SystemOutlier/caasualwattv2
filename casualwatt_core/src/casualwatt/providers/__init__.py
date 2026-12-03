"""Hardware and system energy source providers."""
from .errors import EnergySourceUnavailable
from .factory import UnsupportedEnergyPlatform, create_energy_source, probe_capabilities
from .gpu import (
    AmdgpuHwmonEnergySource,
    AmdSmiEnergySource,
    AmdSmiMonitorBackend,
    NvidiaNVMLEnergySource,
    NvmlMonitorBackend,
    NvmlWindowedEnergySource,
    select_nvml_measurement_mode,
)
from .gpu_secondary import (
    AmdgpuHwmonBackend,
    NvidiaDcgmBackend,
    NvidiaDcgmEnergySource,
    WindowsAdlBackend,
    WindowsAdlEnergySource,
    discover_amdgpu_hwmon_devices,
)
from .linux_rapl import LinuxRAPLEnergySource, RAPLBackend
from .windows_emi import EMICounterBackend, WindowsEMIEnergySource
from .windows_pawnio import WindowsPawnIOEnergySource

__all__ = [
    "AmdSmiEnergySource",
    "AmdSmiMonitorBackend",
    "AmdgpuHwmonBackend",
    "AmdgpuHwmonEnergySource",
    "EMICounterBackend",
    "EnergySourceUnavailable",
    "LinuxRAPLEnergySource",
    "NvidiaDcgmBackend",
    "NvidiaDcgmEnergySource",
    "NvidiaNVMLEnergySource",
    "NvmlMonitorBackend",
    "NvmlWindowedEnergySource",
    "RAPLBackend",
    "UnsupportedEnergyPlatform",
    "WindowsAdlBackend",
    "WindowsAdlEnergySource",
    "WindowsEMIEnergySource",
    "WindowsPawnIOEnergySource",
    "create_energy_source",
    "discover_amdgpu_hwmon_devices",
    "probe_capabilities",
    "select_nvml_measurement_mode",
]
