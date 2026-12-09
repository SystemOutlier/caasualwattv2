"""Framework-independent use case for measuring one bounded workload."""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import asdict, dataclass, field, replace
from math import hypot
from typing import Callable
from uuid import uuid4

from ..attribution.allocator import allocate_by_cpu_busy_time
from ..domain import (
    BaselineAnalysisEvidence,
    BaselineSample,
    BaselineSessionEvidence,
    BaselineWindowEvidence,
    EnergyKind,
    EnergyQuantity,
    MeasurementResult,
    MeasurementStatus,
    QualityAssessment,
    TimeInterval,
)
from ..ports import BaselineProvider, EnergySource, WorkloadObserver
from ..protocol.gating import (
    MetrologicalGateConfig,
    evaluate_quality_gate,
    propagate_dual_incremental_uncertainty,
    propagate_incremental_uncertainty_j,
)
from ..protocol.session import BaselineSessionWorkflow


@dataclass(frozen=True, slots=True)
class MeasurementRequest:
    workload_id: str
    method: str
    domain: str
    session_id: str
    result_id: str | None = None
    metadata: dict[str, object] | None = None
    run_id: str | None = None
    protocol_version: str = "casualwatt-v2"
    configuration: Mapping[str, object] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if not all(v.strip() for v in (self.workload_id, self.method, self.domain, self.session_id)):
            raise ValueError("workload_id, method, domain and session_id are required")
        if self.run_id is not None and not self.run_id.strip():
            raise ValueError("run_id must be non-empty when supplied")
        if not self.protocol_version.strip():
            raise ValueError("protocol_version is required")
        object.__setattr__(self, "configuration", dict(self.configuration))


class MeasurementService:
    """Capture gross energy, derive baseline-adjusted energy, gate quality, and attribute."""

    def __init__(
        self,
        source: EnergySource,
        baselines: BaselineProvider,
        observer: WorkloadObserver,
        *,
        gate_config: MetrologicalGateConfig | None = None,
    ):
        self._source = source
        self._baselines = baselines
        self._observer = observer
        self._gate_config = gate_config or MetrologicalGateConfig()

    def execute(
        self,
        request: MeasurementRequest,
        workload: Callable[[], object],
        *,
        baseline_session: BaselineSessionWorkflow | None = None,
        has_interference: bool = False,
        uses_heuristic_fallback: bool = False,
    ) -> MeasurementResult:
        if baseline_session is not None and (
            baseline_session.session_id != request.session_id
            or baseline_session.method != request.method
            or baseline_session.domain != request.domain
        ):
            raise ValueError("baseline session does not match measurement session/method/domain")

        result_id = request.result_id or str(uuid4())
        run_id = request.run_id or str(uuid4())
        reasons: list[str] = []
        errors: dict[str, str] = {}
        metadata = dict(request.metadata or {})

        if baseline_session is not None:
            try:
                baseline_session.begin()
            except Exception as exc:
                errors["baseline_pre"] = self._error_text(exc)

        observation = None
        observer_started = False
        try:
            observation = self._observer.begin(request.workload_id)
            observer_started = True
        except Exception as exc:
            errors["observer_begin"] = self._error_text(exc)

        start = None
        try:
            start = self._source.read()
        except Exception as exc:
            errors["counter_start"] = self._error_text(exc)
        if start is not None and (start.method, start.domain) != (request.method, request.domain):
            reasons.append("counter_start_method_or_domain_mismatch")

        workload_error = None
        try:
            workload()
        except Exception as exc:
            workload_error = self._error_text(exc)

        end = None
        try:
            end = self._source.read()
        except Exception as exc:
            errors["counter_end"] = self._error_text(exc)

        usage = None
        if observer_started:
            try:
                usage = self._observer.finish(observation)
            except Exception as exc:
                errors["observer_finish"] = self._error_text(exc)

        baseline_session_result = None
        if baseline_session is not None:
            try:
                baseline_session_result = baseline_session.finish()
            except Exception as exc:
                errors["baseline_post"] = self._error_text(exc)
        baseline_evidence = (
            self._baseline_session_evidence(baseline_session_result)
            if baseline_session_result is not None
            else None
        )

        if start is None or end is None:
            reasons.append("counter_interval_unavailable")
            quality = evaluate_quality_gate(
                gross_energy=None,
                incremental_energy=None,
                baseline=None,
                baseline_analysis=baseline_evidence.analysis if baseline_evidence else None,
                duration_s=None,
                has_interference=has_interference,
                uses_heuristic_fallback=uses_heuristic_fallback,
                config=self._gate_config,
            )
            return self._identify(
                MeasurementResult(
                    result_id,
                    None,
                    MeasurementStatus.INCOMPLETE,
                    None,
                    None,
                    None,
                    None,
                    None,
                    start,
                    end,
                    usage,
                    tuple(reasons),
                    workload_error,
                    metadata,
                    baseline_session=baseline_evidence,
                    quality=quality,
                    errors=errors,
                ),
                request,
                run_id,
            )

        identity_ok = (
            start.counter_id == end.counter_id
            and start.method == end.method
            and start.domain == end.domain
        )
        domain_ok = (start.method, start.domain) == (request.method, request.domain)
        unit_ok = (
            start.raw_unit is None
            and end.raw_unit is None
        ) or (
            bool(start.raw_unit)
            and bool(end.raw_unit)
            and start.raw_unit == end.raw_unit
        )
        monotonic_ok = end.value_j >= start.value_j and end.monotonic_s > start.monotonic_s
        if not identity_ok or not domain_ok or not unit_ok or not monotonic_ok:
            if not identity_ok:
                reasons.append("counter_identity_changed")
            if not domain_ok:
                reasons.append("counter_method_or_domain_mismatch")
            if not unit_ok:
                reasons.append("counter_raw_unit_mismatch")
            if not monotonic_ok:
                reasons.append("counter_reset_or_nonmonotonic")
            quality = evaluate_quality_gate(
                gross_energy=None,
                incremental_energy=None,
                baseline=None,
                baseline_analysis=baseline_evidence.analysis if baseline_evidence else None,
                duration_s=None,
                has_interference=has_interference,
                uses_heuristic_fallback=uses_heuristic_fallback,
                device_identity_verified=identity_ok,
                counter_continuity_verified=monotonic_ok,
                domain_consistent=domain_ok,
                unit_verified=unit_ok,
                config=self._gate_config,
            )
            return self._identify(
                MeasurementResult(
                    result_id,
                    None,
                    MeasurementStatus.INVALID,
                    None,
                    None,
                    None,
                    None,
                    None,
                    start,
                    end,
                    usage,
                    tuple(reasons),
                    workload_error,
                    metadata,
                    baseline_session=baseline_evidence,
                    quality=quality,
                    errors=errors,
                ),
                request,
                run_id,
            )

        interval = TimeInterval(start.monotonic_s, end.monotonic_s)
        gross_u = (
            hypot(start.uncertainty_j, end.uncertainty_j)
            if start.uncertainty_j is not None and end.uncertainty_j is not None
            else None
        )
        is_modelled_source = any(
            token in start.method.lower() or token in str(metadata.get("provenance", "")).lower()
            for token in ("modelled", "simulated", "heuristic", "estimated")
        )
        gross_semantics = "sensor_reported_unqualified" if gross_u is not None else "unavailable"
        gross = EnergyQuantity(
            end.value_j - start.value_j,
            EnergyKind.MODELLED if is_modelled_source else EnergyKind.MEASURED,
            start.method,
            start.domain,
            gross_u,
            ("counter_start", "counter_end"),
            (
                "raw sensor uncertainty lacks explicit k=1 GUM certificate; marked unqualified"
                if gross_u is not None
                else "sensor provider reported no gross energy uncertainty",
            ),
            uncertainty_semantics=gross_semantics,
            coverage_factor_k=None,
            qualified_for_gum=False,
            partial_gross_uncertainty_j=gross_u,
        )

        if baseline_session is None:
            try:
                baseline = self._baselines.current(
                    session_id=request.session_id,
                    method=start.method,
                    domain=start.domain,
                )
            except Exception as exc:
                baseline = None
                errors["baseline_provider"] = self._error_text(exc)
        else:
            baseline = (
                baseline_session_result.analysis.snapshot
                if baseline_session_result is not None and baseline_session_result.analysis is not None
                else None
            )

        if baseline is not None and (
            baseline.method != start.method
            or baseline.domain != start.domain
            or baseline.session_id != request.session_id
        ):
            reasons.append("baseline_method_domain_or_session_mismatch")
            baseline = None

        baseline_is_unstable = baseline is not None and baseline.stability != "stable"
        if baseline_is_unstable:
            reasons.append("baseline_not_stable")
            reasons.append("incremental_energy_computed_from_unstable_baseline")

        baseline_energy = incremental = None
        if baseline is None:
            reasons.append("baseline_unavailable_incremental_not_computed")
        else:
            baseline_j = baseline.power_w * interval.duration_s
            baseline_u = (
                baseline.uncertainty_w * interval.duration_s
                if baseline.uncertainty_w is not None
                else None
            )
            baseline_notes = [
                f"session_id={baseline.session_id}",
                f"profile_id={baseline.profile_id}",
                f"protocol_version={baseline.protocol_version}",
                f"baseline_type={baseline.baseline_type}",
            ]
            if baseline_is_unstable:
                baseline_notes.append(
                    f"WARNING: baseline stability={baseline.stability}; retained with instability warning"
                )
            baseline_energy = EnergyQuantity(
                baseline_j,
                EnergyKind.DERIVED,
                "session_baseline_power_times_counter_interval",
                baseline.domain,
                baseline_u,
                ("baseline.power_w", "counter_interval.duration_s"),
                tuple(baseline_notes),
            )
            incremental_u = propagate_incremental_uncertainty_j(
                gross_uncertainty_j=gross_u,
                baseline_uncertainty_w=baseline.uncertainty_w,
                duration_s=interval.duration_s,
            )
            dual_budget = propagate_dual_incremental_uncertainty(
                duration_s=interval.duration_s,
                gross_standard_uncertainty_j=None,
                gross_qualified_for_gum=False,
                baseline_standard_uncertainty_w=baseline.standard_uncertainty_w,
                baseline_qualified_for_gum=baseline.standard_uncertainty_w is not None,
                gross_conservative_bound_j=None,
                baseline_conservative_bound_w=baseline.conservative_bound_w,
                gross_unqualified_uncertainty_j=gross_u,
                independence_assumed=True,
            )
            if dual_budget.standard_uncertainty_j is not None:
                inc_semantics = "gum_standard_k1"
            elif incremental_u is not None:
                inc_semantics = "combined_unqualified_legacy_rss"
            elif gross_u is None and baseline.uncertainty_w is not None:
                inc_semantics = "partial_baseline_only"
            elif gross_u is not None and baseline.uncertainty_w is None:
                inc_semantics = "partial_gross_only"
            else:
                inc_semantics = "unavailable"
            inc_notes = [
                "signed value retained; total GUM and total conservative bound remain None when any component is missing/unqualified",
                *dual_budget.reasons,
            ]
            if baseline_is_unstable:
                inc_notes.append(
                    f"WARNING: baseline unstable (stability={baseline.stability}); incremental value shown for visibility only"
                )
            incremental = EnergyQuantity(
                gross.joules - baseline_j,
                EnergyKind.MODELLED if is_modelled_source else EnergyKind.DERIVED,
                "gross_minus_session_baseline",
                start.domain,
                incremental_u,
                ("gross_energy", "baseline_energy"),
                tuple(inc_notes),
                uncertainty_semantics=inc_semantics,
                coverage_factor_k=1.0 if dual_budget.standard_uncertainty_j is not None else None,
                qualified_for_gum=dual_budget.standard_uncertainty_j is not None,
                standard_uncertainty_j=dual_budget.standard_uncertainty_j,
                conservative_bound_j=dual_budget.conservative_bound_j,
                partial_baseline_standard_uncertainty_j=dual_budget.partial_baseline_standard_uncertainty_j,
                partial_baseline_conservative_bound_j=dual_budget.partial_baseline_conservative_bound_j,
                partial_gross_uncertainty_j=dual_budget.partial_gross_unqualified_uncertainty_j,
            )

        attribution = allocate_by_cpu_busy_time(incremental, usage, reasons)
        anomaly_detected = bool(metadata.get("anomaly_detected", False))
        sample_interval_valid = bool(metadata.get("sample_interval_valid", True))
        quality: QualityAssessment = evaluate_quality_gate(
            gross_energy=gross,
            incremental_energy=incremental,
            baseline=baseline,
            baseline_analysis=baseline_evidence.analysis if baseline_evidence else None,
            duration_s=interval.duration_s,
            has_interference=has_interference,
            uses_heuristic_fallback=uses_heuristic_fallback,
            device_identity_verified=identity_ok,
            counter_continuity_verified=monotonic_ok,
            domain_consistent=domain_ok,
            unit_verified=unit_ok,
            sample_interval_valid=sample_interval_valid,
            anomaly_detected=anomaly_detected,
            config=self._gate_config,
        )
        status = (
            MeasurementStatus.WORKLOAD_FAILED
            if workload_error
            else (
                MeasurementStatus.COMPLETE
                if baseline is not None
                else MeasurementStatus.INCOMPLETE
            )
        )
        return self._identify(
            MeasurementResult(
                result_id,
                interval,
                status,
                gross,
                baseline_energy,
                incremental,
                attribution,
                baseline,
                start,
                end,
                usage,
                tuple(reasons),
                workload_error,
                metadata,
                baseline_session=baseline_evidence,
                quality=quality,
                errors=errors,
            ),
            request,
            run_id,
        )

    @staticmethod
    def _identify(
        result: MeasurementResult,
        request: MeasurementRequest,
        run_id: str,
    ) -> MeasurementResult:
        return replace(
            result,
            session_id=request.session_id,
            workload_id=request.workload_id,
            method=request.method,
            domain=request.domain,
            run_id=run_id,
            protocol_version=request.protocol_version,
            configuration=dict(request.configuration),
        )

    @staticmethod
    def _error_text(exc: Exception) -> str:
        return f"{type(exc).__name__}: {exc}"

    @staticmethod
    def _baseline_session_evidence(result) -> BaselineSessionEvidence:
        def window_evidence(acquisition):
            window = acquisition.window
            return BaselineWindowEvidence(
                window_id=window.window_id if window is not None else acquisition.window_id,
                start_monotonic_s=acquisition.start_monotonic_s,
                end_monotonic_s=acquisition.end_monotonic_s,
                acquisition_status=acquisition.acquisition_status,
                tail_cv_percent=acquisition.tail_cv_percent,
                samples=tuple(
                    BaselineSample(
                        x.monotonic_s,
                        x.power_w,
                        getattr(x, "counter_start", None),
                        getattr(x, "counter_end", None),
                    )
                    for x in acquisition.observations
                ),
                reasons=tuple(acquisition.reasons)
                + ((acquisition.failure,) if acquisition.failure else ()),
            )

        pre_acquisitions = getattr(result, "pre_acquisitions", ()) or (result.pre_acquisition,)
        post_acquisitions = getattr(result, "post_acquisitions", ()) or (
            (result.post_acquisition,) if result.post_acquisition is not None else ()
        )
        analysis = result.analysis

        # BaselineSessionEvidence validates distinct pre_window/post_window; create explicit
        # synthetic marker if pre-only legacy mode was run without post_windows.
        pre_window = window_evidence(pre_acquisitions[0])
        if post_acquisitions:
            post_window = window_evidence(post_acquisitions[0])
            post_windows = tuple(window_evidence(x) for x in post_acquisitions)
        else:
            post_window = BaselineWindowEvidence(
                window_id=f"{result.session_id}:post:omitted",
                start_monotonic_s=None,
                end_monotonic_s=None,
                acquisition_status="failed",
                samples=(),
                reasons=("post_phase_omitted_legacy_v1",),
            )
            post_windows = (post_window,)

        return BaselineSessionEvidence(
            session_id=result.session_id,
            profile_id=result.profile_id,
            protocol_config=(
                asdict(result.protocol_config)
                if getattr(result, "protocol_config", None) is not None
                else None
            ),
            acquisition_config=(
                {
                    **asdict(result.acquisition_config),
                    "blocks_per_phase": getattr(result, "blocks_per_phase", 1),
                    "max_blocks_per_phase": getattr(result, "max_blocks_per_phase", 1),
                }
                if getattr(result, "acquisition_config", None) is not None
                else None
            ),
            pre_window=pre_window,
            post_window=post_window,
            pre_windows=tuple(window_evidence(x) for x in pre_acquisitions),
            post_windows=post_windows,
            analysis=(
                BaselineAnalysisEvidence(
                    pre_median_w=analysis.pre_median_w,
                    post_median_w=analysis.post_median_w,
                    pre_cv_percent=analysis.pre_cv_percent,
                    post_cv_percent=analysis.post_cv_percent,
                    pre_post_drift_percent=analysis.pre_post_drift_percent,
                    estimator_standard_error_w=analysis.estimator_standard_error_w,
                    conservative_semi_range_w=getattr(analysis, "conservative_semi_range_w", None),
                    reasons=tuple(analysis.reasons),
                )
                if analysis is not None
                else None
            ),
        )
