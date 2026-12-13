"""Windows EMI (Energy Metering Interface) pure-ctypes backend & v2 adapter.

No admin privileges required. Reads cumulative energy in picowatt-hours (pWh)
via IOCTL_EMI_GET_MEASUREMENT on compatible Windows EMI v2 CPU package devices,
selecting channels by driver-provided name token (PKG), never by hardcoded array
index. 1 pWh = 3.6e-9 J.

Compatibility limits:
- Requires EMI version 2 (`EMI_VERSION_V2`); EMI v1 devices are intentionally rejected.
- Depends on driver-exposed channel naming containing the `PKG` token; compatibility
  is therefore hardware/driver-dependent and not guaranteed across all Windows 11 hosts.
"""
from __future__ import annotations

import ctypes
from dataclasses import dataclass
from datetime import datetime, timezone
import os
import platform
import re
import struct
import threading
from time import monotonic
from typing import Callable, Dict, List, Optional, Sequence, Tuple

from ..domain import CapabilityDescriptor, EnergyReading
from ..ports import EnergySource
from .errors import EnergySourceUnavailable

INTERFACE_GUID_L1 = 0x45BD8344
INTERFACE_GUID_W1 = 0x7ED6
INTERFACE_GUID_W2 = 0x49CF
INTERFACE_GUID_DATA = (0xA4, 0x40, 0xC2, 0x76, 0xC9, 0x33, 0xB0, 0x53)

IOCTL_GET_VERSION = 0x00224000
IOCTL_GET_METADATA_SIZE = 0x00224004
IOCTL_GET_METADATA = 0x00224008
IOCTL_ENERGY_READ = 0x0022400C

EMI_VERSION_V1 = 1
EMI_VERSION_V2 = 2
UNIT_PWH = 0
PWH_TO_J = 3.6e-9
_DOMAIN_TOKENS = {"PKG": "pkg", "DRAM": "dram", "PP0": "pp0", "PP1": "pp1"}
DOMAIN_NAMES = ("pkg", "dram", "pp0", "pp1")
READER_VERSION = "emi-reader/2"


@dataclass(frozen=True)
class EmiChannel:
    index: int
    name: str
    unit: int
    domain: Optional[str]


@dataclass(frozen=True)
class EmiMetadata:
    version: int
    hardware_oem: str
    hardware_model: str
    hardware_revision: int
    channels: Tuple[EmiChannel, ...]


@dataclass(frozen=True)
class DeviceChoice:
    path: str
    metadata: EmiMetadata
    channel: EmiChannel
    notes: Tuple[str, ...]


def domain_from_channel_name(name: str) -> Optional[str]:
    tokens = {t for t in re.split(r"[^0-9A-Za-z]+", name.upper()) if t}
    found = {_DOMAIN_TOKENS[t] for t in tokens if t in _DOMAIN_TOKENS}
    return found.pop() if len(found) == 1 else None


def _wstr(blob: bytes, offset: int, nbytes: int) -> str:
    return blob[offset : offset + nbytes].decode("utf-16-le", "replace").split("\x00", 1)[0]


def parse_metadata(blob: bytes, version: int) -> EmiMetadata:
    if version != EMI_VERSION_V2:
        raise ValueError(f"unsupported EMI version {version}: V2 required")
    if len(blob) < 68:
        raise ValueError(f"truncated EMI metadata ({len(blob)} bytes < 68)")
    oem = _wstr(blob, 0, 32)
    model = _wstr(blob, 32, 32)
    revision, count = struct.unpack_from("<HH", blob, 64)
    offset = 68
    channels: List[EmiChannel] = []
    for i in range(count):
        if offset + 6 > len(blob):
            raise ValueError(f"channel {i}/{count} beyond metadata bounds")
        unit, name_size = struct.unpack_from("<IH", blob, offset)
        if name_size < 2 or offset + 6 + name_size > len(blob):
            raise ValueError(f"channel {i}: invalid ChannelNameSize={name_size}")
        name = _wstr(blob, offset + 6, name_size)
        channels.append(EmiChannel(i, name, unit, domain_from_channel_name(name)))
        offset += 6 + name_size
    return EmiMetadata(version, oem, model, revision, tuple(channels))


def select_cpu_device(
    devices: Sequence[Tuple[str, EmiMetadata]],
) -> Tuple[List[DeviceChoice], List[Tuple[str, str]]]:
    chosen: List[DeviceChoice] = []
    rejected: List[Tuple[str, str]] = []
    for path, meta in devices:
        pkg = [c for c in meta.channels if c.domain == "pkg"]
        if not pkg:
            names = ", ".join(c.name for c in meta.channels) or "none"
            rejected.append((path, f"no PKG channel (channels: {names})"))
            continue
        wrong_unit = [c for c in pkg if c.unit != UNIT_PWH]
        if wrong_unit:
            rejected.append((path, f"PKG channel unit {wrong_unit[0].unit} != pWh"))
            continue
        distinct = sorted({c.name for c in pkg})
        if len(distinct) > 1:
            rejected.append((path, f"ambiguous_domain: multiple PKG channels ({', '.join(distinct)})"))
            continue
        notes = ()
        if len(pkg) > 1:
            notes = (f"mirrored PKG channel ({len(pkg)}x '{pkg[0].name}'); using index {pkg[0].index}",)
        chosen.append(DeviceChoice(path, meta, pkg[0], notes))
    return chosen, rejected


def choose_single(chosen: Sequence[DeviceChoice]) -> Tuple[Optional[DeviceChoice], str]:
    if not chosen:
        return None, "EMI: no CPU device exposing PKG channel in pWh"
    if len(chosen) > 1:
        return None, (
            f"EMI: ambiguous_domain ({len(chosen)} CPU devices); set CW_EMI_DEVICE explicitly"
        )
    return chosen[0], ""


class EMICounterBackend:
    """Cumulative Windows EMI reader using pure stdlib ctypes."""

    def __init__(self, auto_open: bool = True) -> None:
        self.notes: List[str] = []
        self.available = False
        self.device_path: Optional[str] = None
        self.metadata: Optional[EmiMetadata] = None
        self.channels: List[EmiChannel] = []
        self.last_error: Optional[str] = None
        self._lock = threading.Lock()
        self._handle: Optional[int] = None
        if auto_open:
            self._open()

    @property
    def pkg_channel(self) -> Optional[EmiChannel]:
        for ch in self.channels:
            if ch.domain == "pkg":
                return ch
        return None

    @staticmethod
    def _is_windows() -> bool:
        return platform.system() == "Windows"

    def _win32(self):
        return ctypes.windll.kernel32  # type: ignore[attr-defined]

    def enumerate_device_paths(self) -> List[str]:
        if not self._is_windows():
            return []
        try:
            sde = ctypes.windll.setupapi  # type: ignore[attr-defined]

            class _GUID(ctypes.Structure):
                _fields_ = [
                    ("l", ctypes.c_uint32),
                    ("w1", ctypes.c_uint16),
                    ("w2", ctypes.c_uint16),
                    ("d", ctypes.c_ubyte * 8),
                ]

            class _IFD(ctypes.Structure):
                _fields_ = [
                    ("cbSize", ctypes.c_uint32),
                    ("InterfaceClassGuid", _GUID),
                    ("Flags", ctypes.c_uint32),
                    ("Reserved", ctypes.POINTER(ctypes.c_ulong)),
                ]

            guid = _GUID(
                INTERFACE_GUID_L1,
                INTERFACE_GUID_W1,
                INTERFACE_GUID_W2,
                (ctypes.c_ubyte * 8)(*INTERFACE_GUID_DATA),
            )
            sde.SetupDiGetClassDevsW.restype = ctypes.c_void_p
            sde.SetupDiGetClassDevsW.argtypes = [
                ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_void_p, ctypes.c_uint32,
            ]
            sde.SetupDiEnumDeviceInterfaces.restype = ctypes.c_int
            sde.SetupDiEnumDeviceInterfaces.argtypes = [
                ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint32, ctypes.c_void_p,
            ]
            sde.SetupDiGetDeviceInterfaceDetailW.restype = ctypes.c_int
            sde.SetupDiGetDeviceInterfaceDetailW.argtypes = [
                ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p,
                ctypes.c_uint32, ctypes.POINTER(ctypes.c_uint32), ctypes.c_void_p,
            ]
            hset = sde.SetupDiGetClassDevsW(ctypes.byref(guid), None, None, 0x12)
            if not hset or ctypes.c_ssize_t(hset).value == -1:
                self.last_error = f"SetupDiGetClassDevsW err={ctypes.GetLastError()}"
                return []
            paths: List[str] = []
            for i in range(16):
                ifd = _IFD()
                ifd.cbSize = ctypes.sizeof(ifd)
                if not sde.SetupDiEnumDeviceInterfaces(hset, None, ctypes.byref(guid), i, ctypes.byref(ifd)):
                    break
                sz = ctypes.c_uint32(0)
                sde.SetupDiGetDeviceInterfaceDetailW(hset, ctypes.byref(ifd), None, 0, ctypes.byref(sz), None)
                if not sz.value:
                    continue
                buf = ctypes.create_string_buffer(sz.value)
                detail_size = 8 if ctypes.sizeof(ctypes.c_void_p) == 8 else 4 + ctypes.sizeof(ctypes.c_wchar)
                ctypes.cast(buf, ctypes.POINTER(ctypes.c_uint32))[0] = detail_size
                if sde.SetupDiGetDeviceInterfaceDetailW(hset, ctypes.byref(ifd), buf, sz.value, ctypes.byref(sz), None):
                    paths.append(ctypes.wstring_at(ctypes.addressof(buf) + 4))
            return paths
        except Exception as exc:
            self.last_error = f"SetupAPI enumeration error: {type(exc).__name__}: {exc}"
            return []

    def _open(self) -> bool:
        self.available = False
        self.device_path = None
        self.metadata = None
        self.channels = []
        if not self._is_windows():
            self.last_error = "EMI not available (non-Windows OS)"
            self.notes.append(self.last_error)
            return False
        forced = os.environ.get("CW_EMI_DEVICE")
        candidates = [forced] if forced else self.enumerate_device_paths()
        if not candidates:
            self.last_error = self.last_error or "no EMI device interfaces found"
            self.notes.append(f"EMI unavailable: {self.last_error}")
            return False
        k32 = self._win32()
        k32.CreateFileW.restype = ctypes.c_void_p
        k32.CreateFileW.argtypes = [
            ctypes.c_wchar_p, ctypes.c_uint32, ctypes.c_uint32,
            ctypes.c_void_p, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_void_p,
        ]
        parsed: List[Tuple[str, EmiMetadata]] = []
        rejected: List[Tuple[str, str]] = []
        handles: Dict[str, int] = {}
        for dev in candidates:
            h = k32.CreateFileW(dev, 0x80000000, 3, None, 3, 0x80, None)
            hv = ctypes.c_ssize_t(h).value if h is not None else -1
            if hv == -1:
                rejected.append((dev, f"CreateFileW err={ctypes.GetLastError()}"))
                continue
            meta, why = self._read_metadata(hv)
            if meta is None:
                k32.CloseHandle(ctypes.c_void_p(hv))
                rejected.append((dev, why))
                continue
            parsed.append((dev, meta))
            handles[dev] = hv
        chosen, select_rejected = select_cpu_device(parsed)
        rejected.extend(select_rejected)
        for path, why in rejected:
            self.notes.append(f"EMI device skipped ({path}): {why}")
        choice, why = choose_single(chosen)
        if choice is None:
            for hv in handles.values():
                k32.CloseHandle(ctypes.c_void_p(hv))
            self.last_error = why
            self.notes.append(why)
            return False
        for path, hv in handles.items():
            if path != choice.path:
                k32.CloseHandle(ctypes.c_void_p(hv))
        self._handle = handles[choice.path]
        self.device_path = choice.path
        self.metadata = choice.metadata
        self.channels = list(choice.metadata.channels)
        if self._ioctl_raw() is None:
            self._close_handle()
            self.channels = []
            self.metadata = None
            self.device_path = None
            return False
        self.available = True
        self.notes.extend(choice.notes)
        return True

    def _read_metadata(self, handle: int) -> Tuple[Optional[EmiMetadata], str]:
        raw, why = self._ioctl(handle, IOCTL_GET_VERSION, out_size=8, min_out=2)
        if raw is None:
            return None, f"GET_VERSION failed ({why})"
        version = struct.unpack_from("<H", raw, 0)[0]
        if version != EMI_VERSION_V2:
            return None, f"EMI version {version} unsupported (V2 required)"
        raw, why = self._ioctl(handle, IOCTL_GET_METADATA_SIZE, out_size=8, min_out=4)
        if raw is None:
            return None, f"GET_METADATA_SIZE failed ({why})"
        size = struct.unpack_from("<I", raw, 0)[0]
        if size < 68:
            return None, f"MetadataSize invalid ({size})"
        blob, why = self._ioctl(handle, IOCTL_GET_METADATA, out_size=size, min_out=size)
        if blob is None:
            return None, f"GET_METADATA failed ({why})"
        try:
            return parse_metadata(blob, version), ""
        except ValueError as exc:
            return None, str(exc)

    def _ioctl(self, handle: int, code: int, out_size: int, min_out: int) -> Tuple[Optional[bytes], str]:
        try:
            k32 = self._win32()
            k32.DeviceIoControl.restype = ctypes.c_bool
            k32.DeviceIoControl.argtypes = [
                ctypes.c_void_p, ctypes.c_uint32, ctypes.c_void_p, ctypes.c_uint32,
                ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(ctypes.c_uint32), ctypes.c_void_p,
            ]
            out = ctypes.create_string_buffer(out_size)
            got = ctypes.c_uint32(0)
            ok = k32.DeviceIoControl(
                ctypes.c_void_p(handle), code, None, 0, out, out_size, ctypes.byref(got), None
            )
            if not ok or got.value < min_out:
                return None, f"DeviceIoControl(0x{code:08X}) err={ctypes.GetLastError()} got={got.value}"
            return out.raw[: got.value], ""
        except Exception as exc:
            return None, f"{type(exc).__name__}: {exc}"

    def _ioctl_raw(self) -> Optional[tuple]:
        if self._handle is None or not self.channels:
            return None
        size = 16 * len(self.channels)
        raw, why = self._ioctl(self._handle, IOCTL_ENERGY_READ, out_size=size, min_out=size)
        if raw is None:
            self.last_error = why
            return None
        return struct.unpack(f"<{2 * len(self.channels)}Q", raw[:size])

    def read_raw(self) -> Optional[tuple]:
        if not self.available:
            return None
        with self._lock:
            v = self._ioctl_raw()
            if v is None:
                self._close_handle()
                if self._open():
                    v = self._ioctl_raw()
            return v

    def read_domains(self) -> Optional[Dict[str, tuple]]:
        v = self.read_raw()
        if v is None:
            return None
        out: Dict[str, tuple] = {}
        for ch in self.channels:
            if ch.domain is None:
                continue
            i = ch.index
            out[ch.domain] = (v[2 * i] * PWH_TO_J, v[2 * i + 1], v[2 * i])
        return out or None

    def read_cumulative_energy_j(self) -> Optional[float]:
        d = self.read_domains()
        if d is None or "pkg" not in d:
            return None
        return float(d["pkg"][0])

    def _close_handle(self) -> None:
        h = self._handle
        self._handle = None
        if h is not None and self._is_windows():
            try:
                self._win32().CloseHandle(ctypes.c_void_p(h))
            except Exception:
                pass

    def close(self) -> None:
        with self._lock:
            self._close_handle()
        self.available = False


class WindowsEMIEnergySource(EnergySource):
    """Adapt EMICounterBackend into the v2 cumulative EnergySource port."""

    method = "emi-counter"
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
        self._last_raw_pwh: int | None = None
        self._last_ts_100ns: int | None = None

    @property
    def available(self) -> bool:
        return bool(getattr(self._backend, "available", False))

    def capabilities(self) -> CapabilityDescriptor:
        channel = getattr(self._backend, "pkg_channel", None)
        unit = getattr(channel, "unit", None) if channel is not None else None
        return CapabilityDescriptor(
            method=self.method,
            domain=self.domain,
            available=self.available,
            unit="pWh" if unit == UNIT_PWH else (str(unit) if unit is not None else "pWh"),
            resolution=PWH_TO_J,
            provenance=f"emi-reader/2; counter_id={self.counter_id}",
            limits=(
                "cumulative counter; delta between two reads (1 pWh = 3.6e-9 J)",
                "driver timestamp is 100-ns units (monotonic delta verified; not mapped to wall clock)",
                "package-level CPU counter, not per-process; do not sum PP0/PP1 with PKG",
                "requires EMI v2 device interface (EMI v1 devices rejected) and driver channel token 'PKG' (not guaranteed on all Windows 11 hosts)",
                "VALID quality badge denotes internal quality-gate compliance, not ISO/IEC GUM external calibration",
            ),
            reason=None if self.available else (getattr(self._backend, "last_error", None) or "backend unavailable"),
        )

    @property
    def counter_id(self) -> str:
        channel = getattr(self._backend, "pkg_channel", None)
        metadata = getattr(self._backend, "metadata", None)
        device = getattr(self._backend, "device_path", None)
        if channel is None or metadata is None or not device:
            return "emi:identity-unavailable"
        return "|".join(
            (
                "emi-v2",
                str(device),
                str(metadata.hardware_oem),
                str(metadata.hardware_model),
                f"rev={getattr(metadata, 'hardware_revision', 'unknown')}",
                f"ch={channel.index}:{channel.name}",
                f"unit={channel.unit}",
            )
        )

    def read(self) -> EnergyReading:
        if not self.available:
            reason = getattr(self._backend, "last_error", None) or "backend unavailable"
            raise EnergySourceUnavailable(f"Windows EMI source unavailable: {reason}")
        domains = self._backend.read_domains()
        if domains is None or "pkg" not in domains:
            reason = getattr(self._backend, "last_error", None) or "PKG domain absent"
            raise EnergySourceUnavailable(f"Windows EMI PKG read failed: {reason}")
        cumulative_j, ts_100ns, raw_pwh = domains["pkg"]
        if raw_pwh < 0:
            raise EnergySourceUnavailable(f"Windows EMI anomaly: negative raw counter ({raw_pwh} pWh)")
        if self._last_raw_pwh is not None and raw_pwh < self._last_raw_pwh:
            raise EnergySourceUnavailable(
                f"Windows EMI counter reset/non-monotonic ({raw_pwh} < {self._last_raw_pwh})"
            )
        if self._last_ts_100ns is not None and ts_100ns < self._last_ts_100ns:
            raise EnergySourceUnavailable(
                f"Windows EMI driver timestamp regressed ({ts_100ns} < {self._last_ts_100ns})"
            )
        if (
            self._last_ts_100ns is not None
            and ts_100ns == self._last_ts_100ns
            and self._last_raw_pwh is not None
            and raw_pwh == self._last_raw_pwh
        ):
            raise EnergySourceUnavailable(
                f"Windows EMI stale/frozen counter sample (ts_100ns={ts_100ns}, raw_pwh={raw_pwh})"
            )
        self._last_raw_pwh = int(raw_pwh)
        self._last_ts_100ns = int(ts_100ns)
        return EnergyReading(
            value_j=cumulative_j,
            monotonic_s=self._clock(),
            method=self.method,
            domain=self.domain,
            counter_id=self.counter_id,
            uncertainty_j=None,
            raw_value=raw_pwh,
            raw_unit="pWh",
            backend_version=READER_VERSION,
            wall_time_utc=self._wall_clock(),
        )

    def read_auxiliary_domains(self) -> Dict[str, object]:
        """Expose non-overlapping DRAM alongside PKG while isolating nested PP0/PP1 sub-domains."""
        if not self.available:
            reason = getattr(self._backend, "last_error", None) or "backend unavailable"
            raise EnergySourceUnavailable(f"Windows EMI source unavailable: {reason}")
        domains = self._backend.read_domains()
        if domains is None:
            raise EnergySourceUnavailable("Windows EMI domains unavailable")
        result: Dict[str, object] = {
            "counter_id": self.counter_id,
            "additive_independent_domains": {},
            "non_additive_pkg_subdomains": {},
        }
        if "pkg" in domains:
            result["additive_independent_domains"]["cpu_package_j"] = float(domains["pkg"][0])
        if "dram" in domains:
            result["additive_independent_domains"]["dram_j"] = float(domains["dram"][0])
        for sub in ("pp0", "pp1"):
            if sub in domains:
                result["non_additive_pkg_subdomains"][sub] = float(domains[sub][0])
        return result

    def close(self) -> None:
        close = getattr(self._backend, "close", None)
        if callable(close):
            close()


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")
