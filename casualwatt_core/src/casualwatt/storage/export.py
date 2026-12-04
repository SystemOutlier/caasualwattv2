"""Explicit, versioned CSV exports from canonical MeasurementResult records."""
from __future__ import annotations

from collections.abc import Iterable, Mapping
import csv
import io
import json
from typing import Any

from ..domain import MeasurementResult
from ..estimators.derivation import (
    energy_delay_product_j_s,
    energy_delay_squared_product_j_s2,
)
from ..estimators.network import NETWORK_CSV_TAIL_COLUMNS, VERIFIED_NETWORK_PROFILES

RESULT_CSV_COLUMNS = (
    "schema_version",
    "result_id",
    "run_id",
    "session_id",
    "workload_id",
    "method",
    "domain",
    "protocol_version",
    "status",
    "raw_status",
    "quality_verdict",
    "edp_j_s",
    "ed2p_j_s2",
    "gross_uncertainty_semantics",
    "gross_uncertainty_qualified_for_gum",
    "incremental_standard_uncertainty_j",
    "incremental_conservative_bound_j",
    "partial_baseline_conservative_bound_j",
    "quality_json",
    "interval_json",
    "gross_energy_json",
    "baseline_energy_json",
    "incremental_energy_json",
    "attribution_json",
    "baseline_json",
    "start_reading_json",
    "end_reading_json",
    "workload_usage_json",
    "baseline_session_json",
    "reasons_json",
    "workload_error",
    "errors_json",
    "metadata_json",
    "configuration_json",
    *NETWORK_CSV_TAIL_COLUMNS,
)


def measurement_results_csv(results: Iterable[MeasurementResult | Mapping[str, Any]]) -> str:
    """Return a versioned CSV export preserving provenance in canonical JSON cells."""
    output = io.StringIO(newline="")
    writer = csv.DictWriter(output, fieldnames=RESULT_CSV_COLUMNS, extrasaction="raise")
    writer.writeheader()
    for item in results:
        record = item.as_dict() if isinstance(item, MeasurementResult) else dict(item)
        quality = record.get("quality") if isinstance(record.get("quality"), Mapping) else {}
        gross = record.get("gross_energy") if isinstance(record.get("gross_energy"), Mapping) else {}
        inc = record.get("incremental_energy") if isinstance(record.get("incremental_energy"), Mapping) else {}
        interval = record.get("interval") if isinstance(record.get("interval"), Mapping) else {}
        edp = energy_delay_product_j_s(gross.get("joules"), interval.get("duration_s"))
        ed2p = energy_delay_squared_product_j_s2(gross.get("joules"), interval.get("duration_s"))
        row: dict[str, str] = {
            "schema_version": "casualwatt.measurement-result.csv/2",
            "raw_status": "" if quality.get("raw_status") is None else str(quality.get("raw_status")),
            "quality_verdict": "" if quality.get("verdict") is None else str(quality.get("verdict")),
            "edp_j_s": "" if edp is None else str(edp),
            "ed2p_j_s2": "" if ed2p is None else str(ed2p),
            "gross_uncertainty_semantics": (
                "" if gross.get("uncertainty_semantics") is None else str(gross.get("uncertainty_semantics"))
            ),
            "gross_uncertainty_qualified_for_gum": (
                "" if gross.get("qualified_for_gum") is None else str(bool(gross.get("qualified_for_gum"))).lower()
            ),
            "incremental_standard_uncertainty_j": (
                "" if inc.get("standard_uncertainty_j") is None else str(inc.get("standard_uncertainty_j"))
            ),
            "incremental_conservative_bound_j": (
                "" if inc.get("conservative_bound_j") is None else str(inc.get("conservative_bound_j"))
            ),
            "partial_baseline_conservative_bound_j": (
                ""
                if inc.get("partial_baseline_conservative_bound_j") is None
                else str(inc.get("partial_baseline_conservative_bound_j"))
            ),
        }
        row.update(_extract_network_csv_cells(record))
        for field in (
            "result_id",
            "run_id",
            "session_id",
            "workload_id",
            "method",
            "domain",
            "protocol_version",
            "status",
            "workload_error",
        ):
            value = record.get(field)
            row[field] = "" if value is None else str(value)
        for field in (
            "quality",
            "interval",
            "gross_energy",
            "baseline_energy",
            "incremental_energy",
            "attribution",
            "baseline",
            "start_reading",
            "end_reading",
            "workload_usage",
            "baseline_session",
            "reasons",
            "errors",
            "metadata",
            "configuration",
        ):
            row[f"{field}_json"] = _json_cell(record.get(field))
        writer.writerow(row)
    return output.getvalue()


def _extract_network_csv_cells(record: Mapping[str, Any]) -> dict[str, str]:
    """Serialize locked 6-column network tail block with strict disabled -> empty numeric cells (never '0')."""
    meta = record.get("metadata") if isinstance(record.get("metadata"), Mapping) else {}
    net_raw = record.get("network_energy")
    if not isinstance(net_raw, Mapping):
        net_raw = meta.get("network_energy") if isinstance(meta.get("network_energy"), Mapping) else None
    net_profile_raw = meta.get("network_profile") if isinstance(meta.get("network_profile"), Mapping) else None
    if net_raw is None and net_profile_raw is None:
        return {
            "network_profile_id": "disabled",
            "network_source_doi": "",
            "network_model_family": "none",
            "network_temporal_status": "default_disabled",
            "network_baseload_energy_j": "",
            "network_dynamic_energy_j": "",
        }

    notes_map: dict[str, str] = {}
    if isinstance(net_raw, Mapping) and isinstance(net_raw.get("notes"), (list, tuple)):
        for note in net_raw["notes"]:
            if isinstance(note, str) and "=" in note:
                k, v = note.split("=", 1)
                notes_map[k.strip()] = v.strip()

    profile_id = str(
        (net_profile_raw or {}).get("profile_id")
        or (net_profile_raw or {}).get("profileId")
        or notes_map.get("profile_id")
        or "disabled"
    )
    if profile_id == "disabled":
        return {
            "network_profile_id": "disabled",
            "network_source_doi": "",
            "network_model_family": "none",
            "network_temporal_status": "default_disabled",
            "network_baseload_energy_j": "",
            "network_dynamic_energy_j": "",
        }

    known = VERIFIED_NETWORK_PROFILES.get(profile_id)
    doi = (
        (net_profile_raw or {}).get("doi")
        or notes_map.get("doi")
        or (known.doi if known else None)
    )
    model_family = (
        (net_profile_raw or {}).get("model_family")
        or (net_profile_raw or {}).get("modelFamily")
        or notes_map.get("model_family")
        or (known.model_family if known else "volume_based")
    )
    temporal_status = (
        (net_profile_raw or {}).get("temporal_status")
        or (net_profile_raw or {}).get("temporalStatus")
        or notes_map.get("temporal_status")
        or (known.temporal_status if known else "user_supplied")
    )
    baseload_j = (
        (net_profile_raw or {}).get("baseload_energy_j")
        if (net_profile_raw or {}).get("baseload_energy_j") is not None
        else (net_profile_raw or {}).get("baseloadEnergyJ")
    )
    if baseload_j is None and "baseload_energy_j" in notes_map:
        baseload_j = notes_map["baseload_energy_j"]
    dynamic_j = (
        (net_profile_raw or {}).get("dynamic_energy_j")
        if (net_profile_raw or {}).get("dynamic_energy_j") is not None
        else (net_profile_raw or {}).get("dynamicEnergyJ")
    )
    if dynamic_j is None and "dynamic_energy_j" in notes_map:
        dynamic_j = notes_map["dynamic_energy_j"]

    return {
        "network_profile_id": profile_id,
        "network_source_doi": "" if doi is None else str(doi),
        "network_model_family": str(model_family),
        "network_temporal_status": str(temporal_status),
        "network_baseload_energy_j": "" if baseload_j is None else str(baseload_j),
        "network_dynamic_energy_j": "" if dynamic_j is None else str(dynamic_j),
    }


def _json_cell(value: Any) -> str:
    return json.dumps(
        value,
        ensure_ascii=False,
        allow_nan=False,
        sort_keys=True,
        separators=(",", ":"),
    )
