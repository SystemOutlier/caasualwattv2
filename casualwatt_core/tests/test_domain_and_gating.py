"""Tests for immutable domain invariants, capability matrix, and 3-state fail-closed gate."""
from __future__ import annotations

import unittest

from casualwatt.domain import (
    BaselineAnalysisEvidence,
    BaselineSnapshot,
    CapabilityDescriptor,
    EnergyKind,
    EnergyQuantity,
    EnergyReading,
    QualityVerdict,
    RawQualityStatus,
    build_capability_matrix,
    map_raw_status_to_ui_badge,
)
from casualwatt.protocol.gating import (
    MetrologicalGateConfig,
    evaluate_quality_gate,
    propagate_dual_incremental_uncertainty,
    propagate_incremental_uncertainty_j,
    rectangular_semi_range_to_standard_u,
)


class DomainAndGatingTests(unittest.TestCase):
    def test_energy_quantity_allows_signed_negative_incremental(self) -> None:
        q = EnergyQuantity(
            joules=-4.25,
            kind=EnergyKind.DERIVED,
            method="gross_minus_session_baseline",
            domain="cpu_package",
            uncertainty_j=1.5,
        )
        self.assertEqual(q.joules, -4.25)

    def test_reading_requires_utc_offset(self) -> None:
        with self.assertRaises(ValueError):
            EnergyReading(
                value_j=10.0,
                monotonic_s=1.0,
                method="windows-emi",
                domain="cpu_package",
                counter_id="pkg0",
                wall_time_utc="2026-12-03T10:00:00",
            )
        r = EnergyReading(
            value_j=10.0,
            monotonic_s=1.0,
            method="windows-emi",
            domain="cpu_package",
            counter_id="pkg0",
            wall_time_utc="2026-12-03T10:00:00Z",
        )
        self.assertEqual(r.wall_time_utc, "2026-12-03T10:00:00Z")

    def test_capability_matrix_isolates_provider_failures(self) -> None:
        class _Good:
            def capabilities(self) -> CapabilityDescriptor:
                return CapabilityDescriptor(
                    method="linux-rapl", domain="cpu_package", available=True, unit="uJ"
                )

        class _Boom:
            method = "nvml"
            domain = "gpu"

            def capabilities(self) -> CapabilityDescriptor:
                raise OSError("driver missing")

        matrix = build_capability_matrix({"cpu": _Good(), "gpu": _Boom()})
        self.assertTrue(matrix["cpu"].available)
        self.assertFalse(matrix["gpu"].available)
        self.assertIn("OSError", matrix["gpu"].reason or "")

    def test_gum_rss_uncertainty_propagation(self) -> None:
        u = propagate_incremental_uncertainty_j(
            gross_uncertainty_j=3.0,
            baseline_uncertainty_w=2.0,
            duration_s=2.0,
        )
        self.assertAlmostEqual(u or 0.0, 5.0, places=9)

    def test_rectangular_semi_range_to_standard_u_opt_in_only(self) -> None:
        from math import sqrt

        self.assertAlmostEqual(
            rectangular_semi_range_to_standard_u(1.2, documented_distribution="rectangular"),
            1.2 / sqrt(3.0),
            places=12,
        )
        with self.assertRaises(ValueError):
            rectangular_semi_range_to_standard_u(1.2, documented_distribution="unknown")
        with self.assertRaises(ValueError):
            rectangular_semi_range_to_standard_u(-0.1, documented_distribution="rectangular")

    def test_dual_incremental_uncertainty_channels_and_no_partial_promotion(self) -> None:
        # 1. Both GUM-qualified (k=1) + independence assumed -> RSS exact; both bounds -> linear worst-case sum
        both = propagate_dual_incremental_uncertainty(
            duration_s=5.0,
            gross_standard_uncertainty_j=1.5,
            gross_qualified_for_gum=True,
            baseline_standard_uncertainty_w=0.4,
            baseline_qualified_for_gum=True,
            gross_conservative_bound_j=2.0,
            baseline_conservative_bound_w=0.5,
            independence_assumed=True,
        )
        self.assertAlmostEqual(both.standard_uncertainty_j or 0.0, 2.5, places=9)
        self.assertAlmostEqual(both.conservative_bound_j or 0.0, 4.5, places=9)
        self.assertAlmostEqual(both.partial_baseline_standard_uncertainty_j or 0.0, 2.0, places=9)
        self.assertAlmostEqual(both.partial_baseline_conservative_bound_j or 0.0, 2.5, places=9)

        # 2. Independence not assumed -> GUM RSS must be None while conservative linear bound still valid
        no_indep = propagate_dual_incremental_uncertainty(
            duration_s=5.0,
            gross_standard_uncertainty_j=1.5,
            gross_qualified_for_gum=True,
            baseline_standard_uncertainty_w=0.4,
            baseline_qualified_for_gum=True,
            gross_conservative_bound_j=2.0,
            baseline_conservative_bound_w=0.5,
            independence_assumed=False,
        )
        self.assertIsNone(no_indep.standard_uncertainty_j)
        self.assertAlmostEqual(no_indep.conservative_bound_j or 0.0, 4.5, places=9)

        # 3. Baseline-only bound + unqualified gross -> BOTH totals MUST be None; partial fields isolated
        partial = propagate_dual_incremental_uncertainty(
            duration_s=4.0,
            gross_standard_uncertainty_j=None,
            gross_qualified_for_gum=False,
            baseline_standard_uncertainty_w=None,
            baseline_qualified_for_gum=False,
            gross_conservative_bound_j=None,
            baseline_conservative_bound_w=0.6,
            gross_unqualified_uncertainty_j=1.2,
            independence_assumed=True,
        )
        self.assertIsNone(partial.standard_uncertainty_j)
        self.assertIsNone(partial.conservative_bound_j)
        self.assertAlmostEqual(partial.partial_baseline_conservative_bound_j or 0.0, 2.4, places=9)
        self.assertAlmostEqual(partial.partial_gross_unqualified_uncertainty_j or 0.0, 1.2, places=9)

    def test_raw_status_mapping_to_three_ui_badges(self) -> None:
        self.assertEqual(map_raw_status_to_ui_badge(RawQualityStatus.VALID), QualityVerdict.VALID)
        self.assertEqual(map_raw_status_to_ui_badge(RawQualityStatus.QUALIFIED), QualityVerdict.UNCERTAIN)
        self.assertEqual(map_raw_status_to_ui_badge(RawQualityStatus.INCONCLUSIVE), QualityVerdict.UNCERTAIN)
        self.assertEqual(map_raw_status_to_ui_badge(RawQualityStatus.INVALID), QualityVerdict.UNCERTAIN)
        self.assertEqual(map_raw_status_to_ui_badge(RawQualityStatus.UNAVAILABLE), QualityVerdict.UNAVAILABLE)

    def test_quality_gate_five_raw_states_and_three_ui_verdicts(self) -> None:
        snap = BaselineSnapshot(
            power_w=10.0,
            method="linux-rapl",
            domain="cpu_package",
            session_id="s1",
            profile_id="p1",
            uncertainty_w=0.2,
            stability="stable",
        )
        gross = EnergyQuantity(200.0, EnergyKind.MEASURED, "linux-rapl", "cpu_package", 1.0)
        cfg = MetrologicalGateConfig()

        # VALID case: drift 2%, CV 2%, SNR 50
        inc_ok = EnergyQuantity(100.0, EnergyKind.DERIVED, "gross_minus_session_baseline", "cpu_package", 2.0)
        analysis_ok = BaselineAnalysisEvidence(10.0, 10.2, 2.0, 1.8, 2.0, 0.1, 0.1)
        q_valid = evaluate_quality_gate(
            gross_energy=gross,
            incremental_energy=inc_ok,
            baseline=snap,
            baseline_analysis=analysis_ok,
            duration_s=10.0,
            config=cfg,
        )
        self.assertEqual(q_valid.raw_status, RawQualityStatus.VALID)
        self.assertEqual(q_valid.verdict, QualityVerdict.VALID)

        # VALID within default stability limits (drift 8% <= 15%, CV 3% <= 10%)
        analysis_mod = BaselineAnalysisEvidence(10.0, 10.8, 3.0, 2.5, 8.0, 0.2, 0.4)
        q_within_limits = evaluate_quality_gate(
            gross_energy=gross,
            incremental_energy=inc_ok,
            baseline=snap,
            baseline_analysis=analysis_mod,
            duration_s=10.0,
            config=cfg,
        )
        self.assertEqual(q_within_limits.raw_status, RawQualityStatus.VALID)
        self.assertEqual(q_within_limits.verdict, QualityVerdict.VALID)

        # QUALIFIED -> UNCERTAIN case under a stricter custom valid_max_drift_percent=5.0
        strict_cfg = MetrologicalGateConfig(valid_max_drift_percent=5.0, uncertain_max_drift_percent=15.0)
        q_uncertain = evaluate_quality_gate(
            gross_energy=gross,
            incremental_energy=inc_ok,
            baseline=snap,
            baseline_analysis=analysis_mod,
            duration_s=10.0,
            config=strict_cfg,
        )
        self.assertEqual(q_uncertain.raw_status, RawQualityStatus.QUALIFIED)
        self.assertEqual(q_uncertain.verdict, QualityVerdict.UNCERTAIN)

        # Uncalibrated internal counter (e.g. NVML/EMI/RAPL with qualified_for_gum=False and snr=None)
        # evaluates to VALID when session baseline stability (CV<=10%, Drift<=15%) and energy are healthy
        uncal_gross = EnergyQuantity(200.0, EnergyKind.MEASURED, "nvml", "gpu_board", None, qualified_for_gum=False)
        uncal_inc = EnergyQuantity(
            100.0,
            EnergyKind.DERIVED,
            "gross_minus_session_baseline",
            "gpu_board",
            None,
            uncertainty_semantics="partial_baseline_only",
            qualified_for_gum=False,
        )
        q_uncal_valid = evaluate_quality_gate(
            gross_energy=uncal_gross,
            incremental_energy=uncal_inc,
            baseline=snap if snap.domain == "gpu_board" else BaselineSnapshot(
                power_w=10.0,
                method="nvml",
                domain="gpu_board",
                session_id="s1",
                profile_id="p1",
                uncertainty_w=0.2,
                stability="stable",
            ),
            baseline_analysis=analysis_mod,
            duration_s=10.0,
            config=cfg,
        )
        self.assertEqual(q_uncal_valid.raw_status, RawQualityStatus.VALID)
        self.assertEqual(q_uncal_valid.verdict, QualityVerdict.VALID)
        self.assertIsNone(q_uncal_valid.snr)

        # INVALID -> UNCERTAIN case: drift > 15%
        analysis_bad = BaselineAnalysisEvidence(10.0, 12.0, 2.0, 2.0, 18.2, 0.5, 1.0)
        q_drift = evaluate_quality_gate(
            gross_energy=gross,
            incremental_energy=inc_ok,
            baseline=snap,
            baseline_analysis=analysis_bad,
            duration_s=10.0,
            config=cfg,
        )
        self.assertEqual(q_drift.raw_status, RawQualityStatus.INVALID)
        self.assertEqual(q_drift.verdict, QualityVerdict.UNCERTAIN)

        # INCONCLUSIVE -> UNCERTAIN case: SNR < 3.0
        inc_low_snr = EnergyQuantity(5.0, EnergyKind.DERIVED, "gross_minus_session_baseline", "cpu_package", 2.5)
        q_snr = evaluate_quality_gate(
            gross_energy=gross,
            incremental_energy=inc_low_snr,
            baseline=snap,
            baseline_analysis=analysis_ok,
            duration_s=10.0,
            config=cfg,
        )
        self.assertEqual(q_snr.raw_status, RawQualityStatus.INCONCLUSIVE)
        self.assertEqual(q_snr.verdict, QualityVerdict.UNCERTAIN)

        # UNAVAILABLE case: missing sensor reading
        q_unavail = evaluate_quality_gate(
            gross_energy=None,
            incremental_energy=None,
            baseline=snap,
            baseline_analysis=analysis_ok,
            duration_s=10.0,
            config=cfg,
        )
        self.assertEqual(q_unavail.raw_status, RawQualityStatus.UNAVAILABLE)
        self.assertEqual(q_unavail.verdict, QualityVerdict.UNAVAILABLE)

        # Modelled/estimated energy must NEVER be promoted to VALID
        modelled_gross = EnergyQuantity(200.0, EnergyKind.MODELLED, "cloud_model", "cloud_server", 1.0)
        modelled_inc = EnergyQuantity(100.0, EnergyKind.MODELLED, "gross_minus_session_baseline", "cloud_server", 2.0)
        modelled_snap = BaselineSnapshot(
            power_w=10.0,
            method="cloud_model",
            domain="cloud_server",
            session_id="s1",
            profile_id="p1",
            uncertainty_w=0.2,
            stability="stable",
        )
        q_modelled = evaluate_quality_gate(
            gross_energy=modelled_gross,
            incremental_energy=modelled_inc,
            baseline=modelled_snap,
            baseline_analysis=analysis_ok,
            duration_s=10.0,
            config=cfg,
        )
        self.assertEqual(q_modelled.raw_status, RawQualityStatus.QUALIFIED)
        self.assertEqual(q_modelled.verdict, QualityVerdict.UNCERTAIN)

        # Integrity gate: device identity / continuity / unit mismatch -> INVALID (UNCERTAIN)
        q_unit = evaluate_quality_gate(
            gross_energy=gross,
            incremental_energy=inc_ok,
            baseline=snap,
            baseline_analysis=analysis_ok,
            duration_s=10.0,
            unit_verified=False,
            anomaly_detected=True,
            config=cfg,
        )
        self.assertEqual(q_unit.raw_status, RawQualityStatus.INVALID)
        self.assertEqual(q_unit.verdict, QualityVerdict.UNCERTAIN)

    def test_sum_non_overlapping_energies_prevents_double_counting(self) -> None:
        from casualwatt.domain import sum_non_overlapping_energies

        pkg = EnergyQuantity(50.0, EnergyKind.MEASURED, "linux-rapl", "cpu_package", 0.5)
        dram = EnergyQuantity(12.0, EnergyKind.MEASURED, "linux-rapl", "dram", 0.2)
        pp0 = EnergyQuantity(35.0, EnergyKind.MEASURED, "linux-rapl", "pp0", 0.3)
        gpu = EnergyQuantity(80.0, EnergyKind.MEASURED, "nvml", "gpu_board", 1.0)

        # Disjoint domains: package + DRAM + discrete GPU OK
        total = sum_non_overlapping_energies([pkg, dram, gpu], hardware_topology="discrete")
        self.assertAlmostEqual(total.joules, 142.0)

        # Nested RAPL subdomains rejected
        with self.assertRaises(ValueError):
            sum_non_overlapping_energies([pkg, pp0])

        # APU overlap rejected
        with self.assertRaises(ValueError):
            sum_non_overlapping_energies([pkg, gpu], hardware_topology="apu")

    def test_gate_config_validation_and_fail_closed_uncertainty(self) -> None:
        from casualwatt.domain import MeasurementResult

        for bad_kwargs in (
            {"min_duration_s": 0.0},
            {"min_duration_s": float("nan")},
            {"min_snr_valid": -1.0},
            {"valid_max_cv_percent": float("inf")},
        ):
            with self.assertRaises(ValueError):
                MetrologicalGateConfig(**bad_kwargs)

        # Single-component uncertainty must never be silently promoted to combined incremental u
        self.assertIsNone(
            propagate_incremental_uncertainty_j(
                gross_uncertainty_j=None,
                baseline_uncertainty_w=0.5,
                duration_s=2.0,
            )
        )
        self.assertIsNone(
            propagate_incremental_uncertainty_j(
                gross_uncertainty_j=1.0,
                baseline_uncertainty_w=None,
                duration_s=2.0,
            )
        )

        snap = BaselineSnapshot(
            power_w=10.0,
            method="linux-rapl",
            domain="cpu_package",
            session_id="s1",
            profile_id="p1",
            uncertainty_w=0.2,
            stability="stable",
            standard_uncertainty_w=0.2,
            conservative_bound_w=0.3,
            uncertainty_semantics="gum_standard_k1",
            estimator_se_autocorrelation_accounted=True,
        )
        gross = EnergyQuantity(
            200.0,
            EnergyKind.MEASURED,
            "linux-rapl",
            "cpu_package",
            1.0,
            standard_uncertainty_j=1.0,
            conservative_bound_j=1.5,
            qualified_for_gum=True,
            uncertainty_semantics="gum_standard_k1",
        )
        analysis_ok = BaselineAnalysisEvidence(10.0, 10.1, 1.5, 1.5, 1.0, 0.1, 0.1)

        # Missing baseline_analysis must fail closed (INCONCLUSIVE), never VALID
        inc_ok = EnergyQuantity(
            100.0,
            EnergyKind.DERIVED,
            "gross_minus_session_baseline",
            "cpu_package",
            2.0,
            standard_uncertainty_j=2.0,
            qualified_for_gum=True,
            uncertainty_semantics="gum_standard_k1",
        )
        q_no_analysis = evaluate_quality_gate(
            gross_energy=gross,
            incremental_energy=inc_ok,
            baseline=snap,
            baseline_analysis=None,
            duration_s=10.0,
        )
        self.assertEqual(q_no_analysis.raw_status, RawQualityStatus.INCONCLUSIVE)

        # Partial uncertainty semantics must refuse SNR and fail closed (INCONCLUSIVE)
        inc_partial = EnergyQuantity(
            100.0,
            EnergyKind.DERIVED,
            "gross_minus_session_baseline",
            "cpu_package",
            2.0,
            uncertainty_semantics="partial_baseline_only",
        )
        q_partial = evaluate_quality_gate(
            gross_energy=gross,
            incremental_energy=inc_partial,
            baseline=snap,
            baseline_analysis=analysis_ok,
            duration_s=10.0,
        )
        self.assertEqual(q_partial.raw_status, RawQualityStatus.INCONCLUSIVE)
        self.assertIsNone(q_partial.snr)

        # Serialization preserves uncertainty qualification metadata
        from casualwatt.domain import MeasurementStatus, TimeInterval

        res = MeasurementResult(
            result_id="m-ser",
            interval=TimeInterval(0.0, 10.0),
            status=MeasurementStatus.COMPLETE,
            gross_energy=gross,
            baseline_energy=None,
            incremental_energy=inc_ok,
            attribution=None,
            baseline=snap,
            start_reading=None,
            end_reading=None,
            workload_usage=None,
            quality=q_partial,
        )
        payload = res.as_dict()
        self.assertEqual(payload["gross_energy"]["uncertainty_semantics"], "gum_standard_k1")
        self.assertTrue(payload["gross_energy"]["qualified_for_gum"])
        self.assertEqual(payload["baseline"]["standard_uncertainty_w"], 0.2)
        self.assertEqual(payload["baseline"]["uncertainty_semantics"], "gum_standard_k1")


if __name__ == "__main__":
    unittest.main()
