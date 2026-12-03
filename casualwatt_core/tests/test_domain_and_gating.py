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
    propagate_incremental_uncertainty_j,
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

        # QUALIFIED -> UNCERTAIN case: moderate drift 8% (between 5% and 15%) + good SNR
        analysis_mod = BaselineAnalysisEvidence(10.0, 10.8, 3.0, 2.5, 8.0, 0.2, 0.4)
        q_uncertain = evaluate_quality_gate(
            gross_energy=gross,
            incremental_energy=inc_ok,
            baseline=snap,
            baseline_analysis=analysis_mod,
            duration_s=10.0,
            config=cfg,
        )
        self.assertEqual(q_uncertain.raw_status, RawQualityStatus.QUALIFIED)
        self.assertEqual(q_uncertain.verdict, QualityVerdict.UNCERTAIN)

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


if __name__ == "__main__":
    unittest.main()
