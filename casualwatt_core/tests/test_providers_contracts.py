"""Tests for Windows EMI, Linux RAPL (sysfs fixture + wraparound), GPU units, and PawnIO."""
from __future__ import annotations

from pathlib import Path
import os
import tempfile
import unittest

from casualwatt.providers.errors import EnergySourceUnavailable
from casualwatt.providers.factory import create_energy_source, probe_capabilities
from casualwatt.providers.gpu import (
    AmdSmiEnergySource,
    AmdgpuHwmonEnergySource,
    NvidiaNVMLEnergySource,
    NvmlWindowedEnergySource,
    select_nvml_measurement_mode,
)
from casualwatt.providers.gpu_secondary import (
    AmdgpuHwmonBackend,
    NvidiaDcgmEnergySource,
    WindowsAdlEnergySource,
)
from casualwatt.providers.linux_rapl import LinuxRAPLEnergySource, RAPLBackend
from casualwatt.providers.windows_emi import (
    EmiChannel,
    EmiMetadata,
    PWH_TO_J,
    UNIT_PWH,
    WindowsEMIEnergySource,
    choose_single,
    domain_from_channel_name,
    select_cpu_device,
)
from casualwatt.providers.windows_pawnio import WindowsPawnIOEnergySource


class _FakeClock:
    def __init__(self, start: float = 10.0) -> None:
        self.t = start

    def __call__(self) -> float:
        self.t += 0.5
        return self.t


class ProvidersContractTests(unittest.TestCase):
    def test_emi_unit_conversion_and_channel_selection(self) -> None:
        self.assertEqual(domain_from_channel_name("RAPL_Package0_PKG"), "pkg")
        self.assertEqual(domain_from_channel_name("RAPL_Package0_DRAM"), "dram")
        meta = EmiMetadata(
            version=2,
            hardware_oem="MockOEM",
            hardware_model="MockCPU",
            hardware_revision=1,
            channels=(
                EmiChannel(0, "RAPL_Package0_DRAM", UNIT_PWH, "dram"),
                EmiChannel(1, "RAPL_Package0_PKG", UNIT_PWH, "pkg"),
            ),
        )
        chosen, rejected = select_cpu_device([("\\\\?\\emi0", meta)])
        self.assertEqual(len(rejected), 0)
        choice, err = choose_single(chosen)
        self.assertEqual(err, "")
        assert choice is not None
        self.assertEqual(choice.channel.index, 1)

        class _Backend:
            available = True
            device_path = "\\\\?\\emi0"
            metadata = meta
            pkg_channel = meta.channels[1]
            last_error = None

            def __init__(self) -> None:
                self._vals = iter([1_000_000_000, 2_000_000_000])  # delta = 1e9 pWh = 3.6 J

            def read_domains(self):
                raw = next(self._vals)
                return {"pkg": (raw * PWH_TO_J, 100, raw)}

            def close(self) -> None:
                pass

        src = WindowsEMIEnergySource(_Backend(), clock=_FakeClock())
        r1 = src.read()
        r2 = src.read()
        self.assertAlmostEqual(r2.value_j - r1.value_j, 1_000_000_000 * PWH_TO_J, places=9)
        self.assertEqual(r1.domain, "cpu_package")
        self.assertTrue(src.capabilities().available)

    def test_linux_rapl_sysfs_fixture_and_wraparound(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            dir_name = "intel-rapl_0" if os.name == "nt" else "intel-rapl:0"
            pkg_dir = Path(tmp) / dir_name
            pkg_dir.mkdir(parents=True)
            (pkg_dir / "name").write_text("package-0\n", encoding="utf-8")
            (pkg_dir / "max_energy_range_uj").write_text("1000\n", encoding="utf-8")
            energy_file = pkg_dir / "energy_uj"
            energy_file.write_text("900\n", encoding="utf-8")

            backend = RAPLBackend(root=Path(tmp))
            src = LinuxRAPLEnergySource(backend, clock=_FakeClock())
            r1 = src.read()
            self.assertAlmostEqual(r1.value_j, 0.0, places=9)  # base_uj=900 -> relative 0

            # Simulate counter wraparound past max_energy_range_uj=1000 -> 150 (delta = 250 uJ)
            energy_file.write_text("150\n", encoding="utf-8")
            r2 = src.read()
            self.assertAlmostEqual(r2.value_j - r1.value_j, 250 * 1e-6, places=9)

    def test_gpu_units_nvml_mj_and_amdsmi_uj(self) -> None:
        class _NvmlMock:
            available = True
            energy_counter = True
            index = 0
            name = "RTX Mock"
            _uuid = "GPU-0"

            def read_energy(self):
                return 5000.0, None  # mJ -> 5.0 J

        nv = NvidiaNVMLEnergySource(_NvmlMock(), clock=_FakeClock())
        self.assertAlmostEqual(nv.read().value_j, 5.0, places=9)
        self.assertEqual(nv.domain, "gpu_board")

        class _AmdMock:
            available = True
            energy_counter = True
            index = 0
            name = "Radeon Mock"
            _uuid = "AMD-0"

            def read_energy(self):
                return 2_500_000.0, None  # uJ -> 2.5 J (fixed 1000x bug vs legacy)

        amd = AmdSmiEnergySource(_AmdMock(), clock=_FakeClock())
        self.assertAlmostEqual(amd.read().value_j, 2.5, places=9)

    def test_pawnio_explicit_fallback_fails_when_missing(self) -> None:
        backend = type("_Unavailable", (), {"available": False, "last_error": "no admin"})()
        src = WindowsPawnIOEnergySource(backend)
        with self.assertRaises(EnergySourceUnavailable):
            src.read()
        self.assertFalse(src.capabilities().available)

    def test_factory_unsupported_os_and_probe_never_raises(self) -> None:
        with self.assertRaises(Exception):
            create_energy_source(platform_name="Plan9")
        caps = probe_capabilities(platform_name="Plan9")
        self.assertIn("cpu_package", caps)
        self.assertFalse(caps["cpu_package"].available)
        self.assertIn("gpu_amd_hwmon", caps)
        self.assertIn("gpu_nvidia_dcgm", caps)
        self.assertIn("gpu_amd_adl", caps)

    def test_nvml_cumulative_vs_subsecond_fallback(self) -> None:
        self.assertEqual(
            select_nvml_measurement_mode(
                expected_window_s=2.0, energy_counter_available=True, power_sampler_available=True
            ),
            "nvml_cumulative_mj",
        )
        self.assertEqual(
            select_nvml_measurement_mode(
                expected_window_s=0.25, energy_counter_available=True, power_sampler_available=True
            ),
            "nvml_power_trapezoidal_subsecond",
        )
        self.assertEqual(
            select_nvml_measurement_mode(
                expected_window_s=5.0, energy_counter_available=False, power_sampler_available=True
            ),
            "nvml_power_trapezoidal_fallback",
        )

        class _DualNvmlMock:
            available = True
            energy_counter = True
            index = 0
            name = "RTX Ada"
            _uuid = "GPU-ADA"

            def __init__(self) -> None:
                self._power = iter([100_000.0, 200_000.0])  # 100W -> 200W

            def read_energy(self):
                return 8000.0, None  # 8.0 J

            def read_power_mw(self):
                return next(self._power)

        long_src = NvmlWindowedEnergySource(_DualNvmlMock(), expected_window_s=2.0, clock=_FakeClock())
        self.assertEqual(long_src.method, "nvml-energy")
        self.assertAlmostEqual(long_src.read().value_j, 8.0, places=9)

        short_src = NvmlWindowedEnergySource(_DualNvmlMock(), expected_window_s=0.4, clock=_FakeClock())
        self.assertEqual(short_src.method, "nvml-power-integral")
        r1 = short_src.read()
        r2 = short_src.read()
        self.assertAlmostEqual(r1.value_j, 0.0, places=9)
        self.assertAlmostEqual(r2.value_j, 75.0, places=9)  # avg(100,200)W * 0.5s

    def test_secondary_gpu_hwmon_dcgm_and_adl(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            hwmon_dir = Path(tmp) / "card0" / "device" / "hwmon" / "hwmon1"
            hwmon_dir.mkdir(parents=True)
            pfile = hwmon_dir / "power1_average"
            pfile.write_text("40000000\n", encoding="utf-8")  # 40 W in uW
            backend = AmdgpuHwmonBackend(index=0, drm_root=Path(tmp))
            self.assertTrue(backend.available)
            src = AmdgpuHwmonEnergySource(backend, clock=_FakeClock())
            r1 = src.read()
            pfile.write_text("60000000\n", encoding="utf-8")  # 60 W
            r2 = src.read()
            self.assertAlmostEqual(r1.value_j, 0.0, places=9)
            self.assertAlmostEqual(r2.value_j, 25.0, places=9)  # avg(40,60)*0.5s

        class _DcgmMock:
            available = True
            energy_counter = True
            index = 0
            name = "H100"

            def read_energy_mj(self):
                return 12500.0

        dcgm = NvidiaDcgmEnergySource(_DcgmMock(), expected_window_s=2.0, clock=_FakeClock())
        self.assertAlmostEqual(dcgm.read().value_j, 12.5, places=9)

        adl_unavail = WindowsAdlEnergySource(type("_Adl", (), {"available": False, "error": "no windows"})())
        self.assertFalse(adl_unavail.capabilities().available)
        with self.assertRaises(EnergySourceUnavailable):
            adl_unavail.read()

    def test_provider_hardening_emi_aux_rapl_raw_and_gpu_resets(self) -> None:
        meta = EmiMetadata(
            version=2,
            hardware_oem="MockOEM",
            hardware_model="MockCPU",
            hardware_revision=7,
            channels=(
                EmiChannel(0, "RAPL_Package0_DRAM", UNIT_PWH, "dram"),
                EmiChannel(1, "RAPL_Package0_PKG", UNIT_PWH, "pkg"),
                EmiChannel(2, "RAPL_Package0_PP0", UNIT_PWH, "pp0"),
            ),
        )

        class _AuxEmiBackend:
            available = True
            device_path = "\\\\?\\emi0"
            metadata = meta
            pkg_channel = meta.channels[1]
            last_error = None

            def __init__(self) -> None:
                self._step = 0

            def read_domains(self):
                self._step += 1
                if self._step == 1:
                    return {
                        "pkg": (10.0, 1000, 1000),
                        "dram": (2.0, 1000, 200),
                        "pp0": (6.0, 1000, 600),
                    }
                if self._step == 2:
                    return {
                        "pkg": (12.0, 1002, 1200),
                        "dram": (2.5, 1002, 250),
                        "pp0": (7.0, 1002, 700),
                    }
                # Regressed raw counter on third call (second read()) must fail closed
                return {"pkg": (5.0, 1005, 500)}

        emi = WindowsEMIEnergySource(_AuxEmiBackend(), clock=_FakeClock())
        self.assertIn("rev=7", emi.counter_id)
        self.assertIn("ch=1:RAPL_Package0_PKG", emi.counter_id)
        aux = emi.read_auxiliary_domains()
        self.assertIn("dram_j", aux["additive_independent_domains"])
        self.assertIn("pp0", aux["non_additive_pkg_subdomains"])
        # Note read_auxiliary_domains didn't advance _last_raw_pwh; read() succeeds once then rejects regression
        emi.read()
        with self.assertRaises(EnergySourceUnavailable):
            emi.read()

        with tempfile.TemporaryDirectory() as tmp:
            dir_name = "intel-rapl_0" if os.name == "nt" else "intel-rapl:0"
            pkg_dir = Path(tmp) / dir_name
            pkg_dir.mkdir(parents=True)
            (pkg_dir / "name").write_text("package-0\n", encoding="utf-8")
            (pkg_dir / "max_energy_range_uj").write_text("1000\n", encoding="utf-8")
            (pkg_dir / "energy_uj").write_text("500\n", encoding="utf-8")
            sub_name = "intel-rapl_0_0" if os.name == "nt" else "intel-rapl:0:0"
            sub_dir = Path(tmp) / sub_name
            sub_dir.mkdir(parents=True)
            (sub_dir / "name").write_text("core\n", encoding="utf-8")
            (sub_dir / "energy_uj").write_text("200\n", encoding="utf-8")

            backend = RAPLBackend(root=Path(tmp))
            diag = backend.diagnose()
            self.assertEqual(len(diag["skipped_non_package_zones"]), 1)
            src = LinuxRAPLEnergySource(backend, clock=_FakeClock())
            reading = src.read()
            self.assertEqual(reading.raw_unit, "uJ")
            self.assertIsNotNone(reading.raw_value)

        class _ResetNvmlMock:
            available = True
            energy_counter = True
            index = 0
            name = "RTX Reset"
            _uuid = "GPU-RST"

            def __init__(self) -> None:
                self._vals = iter([5000.0, 4000.0])  # counter decreased!

            def read_energy(self):
                return next(self._vals), None

        nv = NvidiaNVMLEnergySource(_ResetNvmlMock(), clock=_FakeClock())
        nv.read()
        with self.assertRaises(EnergySourceUnavailable):
            nv.read()

    def test_dcgm_fail_closed_stale_counters_and_rapl_reset_guard(self) -> None:
        from casualwatt.providers.gpu_secondary import NvidiaDcgmBackend

        dcgm_backend = NvidiaDcgmBackend(gpu_id=0)
        self.assertFalse(dcgm_backend.available)
        self.assertFalse(dcgm_backend.energy_counter)
        self.assertIsNotNone(dcgm_backend.error)

        # Stale/frozen GPU reading (identical device_ts and raw energy) must fail closed
        class _StaleGpuMock:
            available = True
            energy_counter = True
            index = 0
            name = "RTX Stale"
            _uuid = "GPU-STALE"

            def read_energy(self):
                return 5000.0, 12345.0

        nv_stale = NvidiaNVMLEnergySource(_StaleGpuMock(), clock=_FakeClock())
        nv_stale.read()
        with self.assertRaises(EnergySourceUnavailable):
            nv_stale.read()

        # Stale/frozen EMI reading (identical ts_100ns and raw_pwh) must fail closed
        meta = EmiMetadata(
            version=2,
            hardware_oem="MockOEM",
            hardware_model="MockCPU",
            hardware_revision=1,
            channels=(EmiChannel(0, "RAPL_Package0_PKG", UNIT_PWH, "pkg"),),
        )

        class _StaleEmiBackend:
            available = True
            device_path = "\\\\?\\emi0"
            metadata = meta
            pkg_channel = meta.channels[0]
            last_error = None

            def read_domains(self):
                return {"pkg": (10.0, 5555, 1000)}

            def close(self) -> None:
                pass

        emi_stale = WindowsEMIEnergySource(_StaleEmiBackend(), clock=_FakeClock())
        emi_stale.read()
        with self.assertRaises(EnergySourceUnavailable):
            emi_stale.read()

        # Implausible mid-range RAPL drop (likely counter reset) must raise instead of wraparound inflation
        with tempfile.TemporaryDirectory() as tmp:
            dir_name = "intel-rapl_0" if os.name == "nt" else "intel-rapl:0"
            pkg_dir = Path(tmp) / dir_name
            pkg_dir.mkdir(parents=True)
            (pkg_dir / "name").write_text("package-0\n", encoding="utf-8")
            (pkg_dir / "max_energy_range_uj").write_text("100000000000\n", encoding="utf-8")  # 100 kJ
            energy_file = pkg_dir / "energy_uj"
            energy_file.write_text("1000000000\n", encoding="utf-8")  # 1 kJ (< 50% of max)

            backend = RAPLBackend(root=Path(tmp))
            src = LinuxRAPLEnergySource(backend, clock=_FakeClock())
            src.read()
            # Drop to 100 J over 0.5s -> wraparound would imply ~200 kW (> 5000 W guard)
            energy_file.write_text("100000000\n", encoding="utf-8")
            with self.assertRaises(EnergySourceUnavailable):
                src.read()


if __name__ == "__main__":
    unittest.main()
