"""Versioned append-only SHA-256 hash-chained JSONL journal persistence."""
from __future__ import annotations

from dataclasses import dataclass, field
from hashlib import sha256
import json
import math
import os
from pathlib import Path
import re
from threading import RLock
from typing import Any, Mapping
from uuid import uuid4

from ..domain import MeasurementResult
from ..evaluation.records import EvaluationRecord
from ..protocol.baseline import (
    BaselineProtocolConfig,
    BaselineWindow,
    PowerObservation,
    SessionBaselineAnalyzer,
)
from .export import measurement_results_csv

_GENESIS = "0" * 64
_RUN_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")


def _canonical_json(value: Any) -> bytes:
    return json.dumps(
        value,
        ensure_ascii=False,
        allow_nan=False,
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")


@dataclass(frozen=True, slots=True)
class RunManifest:
    run_id: str
    experiment_id: str
    protocol_version: str
    created_at_utc: str
    software_commit: str
    host_fingerprint: str
    platform: str
    platform_version: str
    source: Mapping[str, Any]
    hardware: Mapping[str, Any] = field(default_factory=dict)
    configuration: Mapping[str, Any] = field(default_factory=dict)
    schema_version: str = "casualwatt.run-manifest/2"

    def __post_init__(self) -> None:
        for name in (
            "run_id",
            "experiment_id",
            "protocol_version",
            "created_at_utc",
            "software_commit",
            "host_fingerprint",
            "platform",
            "platform_version",
            "schema_version",
        ):
            value = getattr(self, name)
            if not isinstance(value, str) or not value.strip():
                raise ValueError(f"{name} is required")
        if not _RUN_ID.fullmatch(self.run_id):
            raise ValueError("run_id must be a safe path component")
        if not self.source:
            raise ValueError("source description is required")
        object.__setattr__(self, "source", dict(self.source))
        object.__setattr__(self, "hardware", dict(self.hardware))
        object.__setattr__(self, "configuration", dict(self.configuration))

    def as_dict(self) -> dict[str, Any]:
        return {
            "schema_version": self.schema_version,
            "run_id": self.run_id,
            "experiment_id": self.experiment_id,
            "protocol_version": self.protocol_version,
            "created_at_utc": self.created_at_utc,
            "software_commit": self.software_commit,
            "host_fingerprint": self.host_fingerprint,
            "platform": self.platform,
            "platform_version": self.platform_version,
            "source": dict(self.source),
            "hardware": dict(self.hardware),
            "configuration": dict(self.configuration),
        }


class CanonicalRunStore:
    """Persist immutable manifests and hash-chained observation/result records."""

    def __init__(self, root: str | os.PathLike[str]):
        self.root = Path(root)
        self._lock = RLock()

    def create_run(self, manifest: RunManifest) -> Path:
        run_dir = self.root / manifest.run_id
        run_dir.mkdir(parents=True, exist_ok=True)
        path = run_dir / "manifest.json"
        payload = _canonical_json(manifest.as_dict()) + b"\n"
        try:
            with path.open("xb") as stream:
                stream.write(payload)
                stream.flush()
                os.fsync(stream.fileno())
        except FileExistsError as exc:
            raise FileExistsError(f"run manifest already exists: {manifest.run_id}") from exc
        return run_dir

    def append_result(self, result: MeasurementResult) -> tuple[str, ...]:
        if not result.run_id or not _RUN_ID.fullmatch(result.run_id):
            raise ValueError("result must have a safe run_id")
        run_dir = self.root / result.run_id
        manifest_path = run_dir / "manifest.json"
        journal_path = run_dir / "journal.jsonl"
        if not manifest_path.is_file():
            raise FileNotFoundError(f"run manifest not found: {result.run_id}")
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        if manifest.get("run_id") != result.run_id:
            raise ValueError("manifest run_id does not match result")
        if manifest.get("protocol_version") != result.protocol_version:
            raise ValueError("manifest protocol_version does not match result")
        with self._lock:
            existing = self.replay(result.run_id)
            if any(
                row.get("record_type") == "measurement_result"
                and row.get("result_id") == result.result_id
                for row in existing
            ):
                raise ValueError(f"result_id already stored: {result.result_id}")
            previous_hash = existing[-1]["record_hash"] if existing else _GENESIS
            events, result_refs = self._raw_events(result)
            result_record = {
                "record_type": "measurement_result",
                "schema_version": "casualwatt.measurement-result/2",
                "result_id": result.result_id,
                "raw_observation_refs": result_refs,
                "result": result.as_dict(),
            }
            return self._append_transaction(journal_path, [*events, result_record], previous_hash)

    def replay(self, run_id: str) -> tuple[dict[str, Any], ...]:
        if not _RUN_ID.fullmatch(run_id):
            raise ValueError("run_id must be a safe path component")
        path = self.root / run_id / "journal.jsonl"
        if not path.exists():
            return ()
        records: list[dict[str, Any]] = []
        pending: dict[str, list[dict[str, Any]]] = {}
        previous_hash = _GENESIS
        with path.open("rb") as stream:
            for line_number, line in enumerate(stream, start=1):
                if not line.endswith(b"\n"):
                    raise ValueError(f"incomplete journal line {line_number}")
                try:
                    record = json.loads(line)
                except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                    raise ValueError(f"invalid journal line {line_number}") from exc
                claimed_hash = record.pop("record_hash", None)
                if record.get("previous_hash") != previous_hash:
                    raise ValueError(f"journal chain mismatch at line {line_number}")
                expected_hash = sha256(_canonical_json(record)).hexdigest()
                if claimed_hash != expected_hash:
                    raise ValueError(f"journal hash mismatch at line {line_number}")
                record["record_hash"] = claimed_hash
                previous_hash = claimed_hash
                record_type = record.get("record_type")
                transaction_id = record.get("transaction_id")
                if record_type in {"transaction_commit", "transaction_abort"}:
                    transaction_records = pending.pop(record["transaction_id"], None)
                    if transaction_records is None or len(transaction_records) != record["record_count"]:
                        raise ValueError(f"journal transaction marker mismatch at line {line_number}")
                    if record_type == "transaction_commit":
                        records.extend(transaction_records)
                    records.append(record)
                elif transaction_id is not None:
                    pending.setdefault(transaction_id, []).append(record)
                else:
                    records.append(record)
        if pending:
            raise ValueError(f"journal contains incomplete transaction(s): {', '.join(pending)}")
        artifact_dir = path.parent / "artifacts"
        for record in records:
            if record.get("record_type") != "artifact_reference":
                continue
            artifact_path = artifact_dir / record["sha256"]
            if not artifact_path.is_file():
                raise ValueError(f"referenced artifact is missing: {record['artifact_id']}")
            digest = sha256()
            size = 0
            with artifact_path.open("rb") as artifact:
                for chunk in iter(lambda: artifact.read(1024 * 1024), b""):
                    digest.update(chunk)
                    size += len(chunk)
            if digest.hexdigest() != record["sha256"] or size != record["size_bytes"]:
                raise ValueError(f"artifact content hash mismatch: {record['artifact_id']}")
        return tuple(records)

    def append_artifact(
        self,
        run_id: str,
        artifact_id: str,
        source: str | os.PathLike[str],
        *,
        media_type: str,
    ) -> dict[str, Any]:
        if not _RUN_ID.fullmatch(run_id) or not _RUN_ID.fullmatch(artifact_id):
            raise ValueError("run_id and artifact_id must be safe identifiers")
        if not media_type.strip():
            raise ValueError("media_type is required")
        run_dir = self.root / run_id
        if not (run_dir / "manifest.json").is_file():
            raise FileNotFoundError(f"run manifest not found: {run_id}")
        existing = self.replay(run_id)
        if any(
            record.get("record_type") == "artifact_reference"
            and record.get("artifact_id") == artifact_id
            for record in existing
        ):
            raise ValueError(f"artifact_id already stored: {artifact_id}")
        source_path = Path(source)
        if not source_path.is_file():
            raise FileNotFoundError(f"artifact source is not a file: {source_path}")
        artifact_dir = run_dir / "artifacts"
        artifact_dir.mkdir(exist_ok=True)
        temporary = artifact_dir / f".{uuid4().hex}.tmp"
        digest = sha256()
        size = 0
        try:
            with source_path.open("rb") as origin, temporary.open("xb") as target:
                while chunk := origin.read(1024 * 1024):
                    target.write(chunk)
                    digest.update(chunk)
                    size += len(chunk)
                target.flush()
                os.fsync(target.fileno())
            content_hash = digest.hexdigest()
            stored_path = artifact_dir / content_hash
            if stored_path.exists():
                temporary.unlink()
            else:
                os.replace(temporary, stored_path)
            with self._lock:
                records = self.replay(run_id)
                if any(
                    record.get("record_type") == "artifact_reference"
                    and record.get("artifact_id") == artifact_id
                    for record in records
                ):
                    raise ValueError(f"artifact_id already stored: {artifact_id}")
                previous_hash = records[-1]["record_hash"] if records else _GENESIS
                payload = {
                    "record_type": "artifact_reference",
                    "schema_version": "casualwatt.artifact-reference/1",
                    "artifact_id": artifact_id,
                    "media_type": media_type,
                    "sha256": content_hash,
                    "size_bytes": size,
                }
                self._append_transaction(run_dir / "journal.jsonl", [payload], previous_hash)
                return next(
                    record
                    for record in self.replay(run_id)
                    if record.get("record_type") == "artifact_reference"
                    and record.get("artifact_id") == artifact_id
                )
        finally:
            if temporary.exists():
                temporary.unlink()

    def replay_measurement(self, run_id: str, result_id: str) -> dict[str, Any]:
        """Recalculate counter-window arithmetic and verify stored baseline & energy fields."""
        records = self.replay(run_id)
        measurement = next(
            (
                record
                for record in records
                if record.get("record_type") == "measurement_result"
                and record.get("result_id") == result_id
            ),
            None,
        )
        if measurement is None:
            raise KeyError(f"measurement result not found: {result_id}")
        by_id = {record.get("observation_id"): record for record in records}
        refs = measurement["raw_observation_refs"]
        start = next(
            (
                by_id[ref]["reading"]
                for ref in refs
                if ref in by_id and by_id[ref].get("role") == "counter_start"
            ),
            None,
        )
        end = next(
            (
                by_id[ref]["reading"]
                for ref in refs
                if ref in by_id and by_id[ref].get("role") == "counter_end"
            ),
            None,
        )
        if start is None or end is None:
            raise ValueError("counter boundary observations are unavailable for replay")
        if (start["counter_id"], start["method"], start["domain"]) != (
            end["counter_id"],
            end["method"],
            end["domain"],
        ):
            raise ValueError("counter identity changed in stored observations")
        duration_s = end["monotonic_s"] - start["monotonic_s"]
        delta_j = end["value_j"] - start["value_j"]
        if duration_s <= 0 or delta_j < 0:
            raise ValueError("stored counter interval is non-monotonic")

        replayed_baseline_samples = 0
        for ref in refs:
            observation = by_id.get(ref)
            if observation is None or observation.get("record_type") != "baseline_power_observation":
                continue
            sample = observation["reading"]
            first, last = sample.get("counter_start"), sample.get("counter_end")
            if first is None and last is None:
                continue
            if first is None or last is None:
                raise ValueError("baseline sample has an incomplete counter interval")
            if (first["counter_id"], first["method"], first["domain"]) != (
                last["counter_id"],
                last["method"],
                last["domain"],
            ):
                raise ValueError("baseline sample counter identity changed")
            sample_duration = last["monotonic_s"] - first["monotonic_s"]
            sample_delta = last["value_j"] - first["value_j"]
            if sample_duration <= 0 or sample_delta < 0:
                raise ValueError("stored baseline counter interval is non-monotonic")
            sampled_power = sample_delta / sample_duration
            if not math.isclose(sampled_power, sample["power_w"], rel_tol=1e-12, abs_tol=1e-12):
                raise ValueError("stored baseline power does not match its counter readings")
            replayed_baseline_samples += 1

        result = measurement["result"]
        baseline = result.get("baseline")
        baseline_session = result.get("baseline_session")
        baseline_config = baseline_session.get("protocol_config") if baseline_session else None
        replayed_baseline = None
        baseline_analysis = None
        baseline_analysis_replayed = False
        if baseline_config is not None and baseline_session is not None:
            pre_records = baseline_session.get("pre_windows") or [baseline_session["pre_window"]]
            post_records = baseline_session.get("post_windows") or [baseline_session["post_window"]]
            pre = tuple(self._baseline_window(window) for window in pre_records)
            config = BaselineProtocolConfig(**baseline_config)
            analyzer = SessionBaselineAnalyzer(config)
            has_real_post = all(
                window.get("start_monotonic_s") is not None
                and window.get("end_monotonic_s") is not None
                and window.get("samples")
                for window in post_records
            )
            if has_real_post:
                post = tuple(self._baseline_window(window) for window in post_records)
                analysis = analyzer.analyze_blocks(
                    pre=pre,
                    post=post,
                    method=result["method"],
                    domain=result["domain"],
                    session_id=baseline_session["session_id"],
                    profile_id=baseline_session["profile_id"],
                )
            else:
                analysis = analyzer.analyze_pre_only(
                    pre=pre,
                    method=result["method"],
                    domain=result["domain"],
                    session_id=baseline_session["session_id"],
                    profile_id=baseline_session["profile_id"],
                )
            replayed_baseline = analysis.snapshot
            baseline_analysis = {
                "pre_median_w": analysis.pre_median_w,
                "post_median_w": analysis.post_median_w,
                "pre_cv_percent": analysis.pre_cv_percent,
                "post_cv_percent": analysis.post_cv_percent,
                "pre_post_drift_percent": analysis.pre_post_drift_percent,
                "estimator_standard_error_w": analysis.estimator_standard_error_w,
                "conservative_semi_range_w": analysis.conservative_semi_range_w,
                "stability": analysis.snapshot.stability,
                "reasons": list(analysis.reasons),
            }
            baseline_analysis_replayed = True
            if baseline is not None and analysis.snapshot.stability != "stable":
                raise ValueError("replayed baseline is unstable but stored result used it")
            if baseline is None and analysis.snapshot.stability == "stable":
                raise ValueError("replayed baseline is stable but stored result omitted it")
            if baseline is not None and not math.isclose(
                analysis.snapshot.power_w, baseline["power_w"], rel_tol=1e-12, abs_tol=1e-12
            ):
                raise ValueError("replayed baseline estimate does not match stored snapshot")
            baseline = (
                {"power_w": analysis.snapshot.power_w, "stability": analysis.snapshot.stability}
                if analysis.snapshot.stability == "stable"
                else None
            )
        else:
            baseline = (
                baseline if baseline is not None and baseline.get("stability") == "stable" else None
            )

        baseline_j = baseline["power_w"] * duration_s if baseline is not None else None
        incremental_j = delta_j - baseline_j if baseline_j is not None else None
        values = {
            "gross_energy_j": delta_j,
            "baseline_energy_j": baseline_j,
            "incremental_energy_j": incremental_j,
        }
        recorded = {
            "gross_energy_j": self._quantity_value(result.get("gross_energy")),
            "baseline_energy_j": self._quantity_value(result.get("baseline_energy")),
            "incremental_energy_j": self._quantity_value(result.get("incremental_energy")),
        }
        matches = {
            name: (value is None and recorded[name] is None)
            or (
                value is not None
                and recorded[name] is not None
                and math.isclose(value, recorded[name], rel_tol=1e-12, abs_tol=1e-12)
            )
            for name, value in values.items()
        }
        if baseline_analysis_replayed:
            stored_baseline = result.get("baseline")
            matches["baseline_snapshot"] = replayed_baseline.stability == (
                stored_baseline or {}
            ).get("stability") and (
                replayed_baseline.stability != "stable"
                or math.isclose(
                    replayed_baseline.power_w,
                    stored_baseline["power_w"],
                    rel_tol=1e-12,
                    abs_tol=1e-12,
                )
            )
        return {
            "result_id": result_id,
            "duration_s": duration_s,
            "baseline_samples_replayed": replayed_baseline_samples,
            "baseline_analysis_replayed": baseline_analysis_replayed,
            "baseline_analysis": baseline_analysis,
            **values,
            "matches_recorded": matches,
        }

    def export_csv(self, run_id: str) -> str:
        result_records = (
            record["result"]
            for record in self.replay(run_id)
            if record.get("record_type") == "measurement_result"
        )
        return measurement_results_csv(result_records)

    def append_evaluation(self, evaluation: EvaluationRecord) -> tuple[str, ...]:
        run_id = evaluation.run_id
        if not _RUN_ID.fullmatch(run_id):
            raise ValueError("evaluation run_id must be a safe path component")
        run_dir = self.root / run_id
        manifest_path = run_dir / "manifest.json"
        if not manifest_path.is_file():
            raise FileNotFoundError(f"run manifest not found: {run_id}")
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        if manifest.get("experiment_id") != evaluation.experiment_id:
            raise ValueError("manifest experiment_id does not match evaluation")
        with self._lock:
            records = self.replay(run_id)
            if any(
                record.get("record_type") == "evaluation_record"
                and record.get("evaluation_id") == evaluation.evaluation_id
                for record in records
            ):
                raise ValueError(f"evaluation_id already stored: {evaluation.evaluation_id}")
            artifact_ids = {
                record.get("artifact_id")
                for record in records
                if record.get("record_type") == "artifact_reference"
            }
            references = {evaluation.raw_output_artifact_id, *evaluation.adjudication_artifact_ids}
            missing = references - artifact_ids
            if missing:
                raise ValueError(
                    f"evaluation references unstored artifact(s): {', '.join(sorted(missing))}"
                )
            previous_hash = records[-1]["record_hash"] if records else _GENESIS
            payload = {
                "record_type": "evaluation_record",
                "schema_version": "casualwatt.evaluation-record/1",
                "evaluation_id": evaluation.evaluation_id,
                "evaluation": evaluation.as_dict(),
            }
            return self._append_transaction(run_dir / "journal.jsonl", [payload], previous_hash)

    @staticmethod
    def _quantity_value(quantity):
        return None if quantity is None else quantity["joules"]

    @staticmethod
    def _baseline_window(window):
        if window["start_monotonic_s"] is None or window["end_monotonic_s"] is None:
            raise ValueError("baseline window bounds are unavailable for replay")
        observations = tuple(
            PowerObservation(sample["monotonic_s"], sample["power_w"])
            for sample in window["samples"]
        )
        return BaselineWindow(
            window["window_id"],
            window["start_monotonic_s"],
            window["end_monotonic_s"],
            observations,
        )

    @staticmethod
    def _raw_events(result: MeasurementResult):
        records: list[dict[str, Any]] = []
        refs: list[str] = []
        serialized = result.as_dict()
        if result.start_reading is not None:
            obs_id = f"{result.result_id}:counter-start"
            records.append({
                "record_type": "raw_counter_reading",
                "schema_version": "casualwatt.raw-observation/1",
                "observation_id": obs_id,
                "role": "counter_start",
                "reading": serialized["start_reading"],
            })
            refs.append(obs_id)
        if result.end_reading is not None:
            obs_id = f"{result.result_id}:counter-end"
            records.append({
                "record_type": "raw_counter_reading",
                "schema_version": "casualwatt.raw-observation/1",
                "observation_id": obs_id,
                "role": "counter_end",
                "reading": serialized["end_reading"],
            })
            refs.append(obs_id)
        if result.baseline_session is not None:
            baseline = serialized["baseline_session"]
            for phase in ("pre_windows", "post_windows"):
                for window in baseline[phase]:
                    for index, sample in enumerate(window["samples"]):
                        obs_id = f"{result.result_id}:{window['window_id']}:{index}"
                        records.append({
                            "record_type": "baseline_power_observation",
                            "schema_version": "casualwatt.raw-observation/1",
                            "observation_id": obs_id,
                            "window_id": window["window_id"],
                            "reading": sample,
                        })
                        refs.append(obs_id)
        return records, refs

    @staticmethod
    def _seal(payload: dict[str, Any], previous_hash: str):
        record = {**payload, "previous_hash": previous_hash}
        digest = sha256(_canonical_json(record)).hexdigest()
        return {**record, "record_hash": digest}, digest

    def _append_transaction(self, path: Path, payloads: list[dict[str, Any]], previous_hash: str):
        transaction_id = uuid4().hex
        hashes: list[str] = []
        for payload in payloads:
            envelope, previous_hash = self._seal(
                {**payload, "transaction_id": transaction_id},
                previous_hash,
            )
            self._append_line(path, envelope)
            hashes.append(envelope["record_hash"])
        marker, _ = self._seal(
            {
                "record_type": "transaction_commit",
                "schema_version": "casualwatt.journal-transaction/1",
                "transaction_id": transaction_id,
                "record_count": len(payloads),
            },
            previous_hash,
        )
        self._append_line(path, marker)
        hashes.append(marker["record_hash"])
        return tuple(hashes)

    def abort_incomplete_transaction(self, run_id: str, reason: str) -> dict[str, Any]:
        if not _RUN_ID.fullmatch(run_id):
            raise ValueError("run_id must be a safe path component")
        if not reason.strip():
            raise ValueError("abort reason is required")
        path = self.root / run_id / "journal.jsonl"
        previous_hash = _GENESIS
        pending: dict[str, list[dict[str, Any]]] = {}
        with path.open("rb") as stream:
            for line_number, line in enumerate(stream, start=1):
                if not line.endswith(b"\n"):
                    raise ValueError(
                        f"incomplete journal line {line_number}; cannot safely append abort marker"
                    )
                record = json.loads(line)
                claimed_hash = record.pop("record_hash", None)
                if record.get("previous_hash") != previous_hash:
                    raise ValueError(f"journal chain mismatch at line {line_number}")
                expected_hash = sha256(_canonical_json(record)).hexdigest()
                if claimed_hash != expected_hash:
                    raise ValueError(f"journal hash mismatch at line {line_number}")
                record["record_hash"] = claimed_hash
                previous_hash = claimed_hash
                if record.get("record_type") in {"transaction_commit", "transaction_abort"}:
                    pending.pop(record["transaction_id"], None)
                elif record.get("transaction_id") is not None:
                    pending.setdefault(record["transaction_id"], []).append(record)
        if len(pending) != 1:
            raise ValueError("journal must contain exactly one incomplete transaction to abort")
        transaction_id, transaction_records = next(iter(pending.items()))
        marker, _ = self._seal(
            {
                "record_type": "transaction_abort",
                "schema_version": "casualwatt.journal-transaction/1",
                "transaction_id": transaction_id,
                "record_count": len(transaction_records),
                "reason": reason,
            },
            previous_hash,
        )
        self._append_line(path, marker)
        return marker

    @staticmethod
    def _append_line(path: Path, record: dict[str, Any]) -> None:
        data = _canonical_json(record) + b"\n"
        descriptor = os.open(path, os.O_CREAT | os.O_APPEND | os.O_WRONLY, 0o600)
        try:
            offset = 0
            while offset < len(data):
                offset += os.write(descriptor, data[offset:])
            os.fsync(descriptor)
        finally:
            os.close(descriptor)
