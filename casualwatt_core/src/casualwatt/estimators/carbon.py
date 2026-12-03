"""Grid carbon intensity resolver (Scope-2 Ember 2024 offline table + optional live API)."""
from __future__ import annotations

from dataclasses import dataclass
import json
import os
import time
from typing import Optional
import urllib.parse
import urllib.request

OFFLINE_CARBON_TABLE: dict[str, float] = {
    "IT": 267.0,
    "FR": 55.0,
    "DE": 396.0,
    "ES": 191.0,
    "GB": 207.0,
    "US": 379.0,
    "CA": 120.0,
    "NO": 30.0,
    "SE": 41.0,
    "PL": 615.0,
    "NL": 311.0,
    "BE": 214.0,
    "CH": 88.0,
    "AT": 165.0,
    "PT": 172.0,
    "WOR": 480.0,
}


@dataclass(frozen=True, slots=True)
class CarbonIntensity:
    gco2eq_per_kwh: float
    zone: str
    source: str
    timestamp: float

    def co2_grams_for_joules(self, joules: float) -> float:
        return (float(joules) / 3_600_000.0) * self.gco2eq_per_kwh


class CarbonIntensityResolver:
    """Resolve grid intensity cleanly without failing closed measurements."""

    def __init__(
        self,
        *,
        api_url: str = "https://api.electricitymap.org/v3/carbon-intensity/latest",
        default_zone: str = "IT",
        cache_ttl_s: float = 3600.0,
    ):
        self._api_url = api_url
        self._default_zone = default_zone
        self._cache_ttl_s = cache_ttl_s
        self._cache: dict[str, tuple[CarbonIntensity, float]] = {}

    def resolve(self, zone: Optional[str] = None) -> CarbonIntensity:
        resolved_zone = (zone or os.environ.get("ECO_CARBON_ZONE") or self._default_zone).strip().upper()
        now = time.time()
        cached = self._cache.get(resolved_zone)
        if cached is not None and (now - cached[1]) < self._cache_ttl_s:
            return cached[0]

        value: float | None = None
        source = ""
        token = os.environ.get("ELECTRICITY_MAPS_API_TOKEN", "").strip()
        if token:
            try:
                query = urllib.parse.urlencode({"zone": resolved_zone})
                headers = (
                    {"X-RapidAPI-Key": token}
                    if "rapidapi" in self._api_url
                    else {"auth-token": token}
                )
                req = urllib.request.Request(f"{self._api_url}?{query}", headers=headers)
                with urllib.request.urlopen(req, timeout=5.0) as resp:
                    data = json.loads(resp.read().decode("utf-8"))
                raw_val = data.get("carbonIntensity")
                if isinstance(raw_val, (int, float)) and raw_val > 0:
                    value = float(raw_val)
                    source = "electricity-maps-api"
            except Exception:
                value = None

        if value is None and resolved_zone in OFFLINE_CARBON_TABLE:
            value = OFFLINE_CARBON_TABLE[resolved_zone]
            source = "offline-default-table-2024"

        if value is None:
            resolved_zone = "WOR"
            value = OFFLINE_CARBON_TABLE["WOR"]
            source = "worst-case-default"

        result = CarbonIntensity(round(value, 2), resolved_zone, source, now)
        self._cache[resolved_zone] = (result, now)
        return result
