"""Unit tests for CasualWatt V4 unified Python Tier 1-5 Cloud Engine."""
from __future__ import annotations

import io
import json
from contextlib import redirect_stdout
import unittest

from casualwatt.cli import main as cli_main
from casualwatt.domain import EnergyKind
from casualwatt.estimators import (
    CalibrationPoint,
    CloudEnergyOrchestrator,
    CloudEstimationRequest,
    EcoloCloudEstimator,
    EmpiricalCloudLookupEntry,
    ParameterProvenance,
    RooflineCloudEstimator,
    SweetSpotEstimator,
    estimate_roofline_cloud_energy,
    fit_sweetspot_model,
    resolve_model_architecture,
)
from casualwatt.estimators.cloud_orchestrator import _is_physically_valid_output
from dataclasses import replace as dc_replace


class CloudEngineV4Tests(unittest.TestCase):
    def test_proprietary_models_fail_closed_in_registry_and_roofline(self) -> None:
        arch, reason = resolve_model_architecture("gpt-4o")
        self.assertIsNone(arch)
        self.assertIsNotNone(reason)

        roof = estimate_roofline_cloud_energy(
            model_name="gpt-4o",
            prompt_tokens=100,
            completion_tokens=200,
        )
        self.assertEqual(roof.status, "unavailable")
        self.assertIsNone(roof.energy)
        self.assertIsNone(roof.total_energy_j)
        self.assertIn("model_architecture_spec", roof.missing_fields)

    def test_roofline_phase_moe_it_pue_and_kv_scaling(self) -> None:
        dense_70b = estimate_roofline_cloud_energy(
            model_name="meta-llama/Llama-3.3-70B-Instruct",
            prompt_tokens=512,
            completion_tokens=256,
            gpu_id="H100_SXM",
            pue_override=1.20,
        )
        self.assertEqual(dense_70b.status, "ok")
        assert dense_70b.energy is not None
        assert dense_70b.total_energy_j is not None
        assert dense_70b.it_energy_j is not None
        assert dense_70b.pue_overhead_j is not None
        assert dense_70b.prefill_energy_j is not None
        assert dense_70b.decode_energy_j is not None
        assert dense_70b.range_min_j is not None
        assert dense_70b.range_max_j is not None
        assert dense_70b.scenario_envelope_semi_width_j is not None

        self.assertEqual(dense_70b.energy.kind, EnergyKind.MODELLED)
        self.assertEqual(dense_70b.energy.domain, "cloud_server")
        self.assertFalse(dense_70b.energy.qualified_for_gum)
        # Scenario envelope must NOT be reported as a metrological uncertainty or statistical CI
        self.assertIsNone(dense_70b.uncertainty_semi_width_j)
        self.assertIsNone(dense_70b.energy.uncertainty_j)
        self.assertIsNone(dense_70b.energy.standard_uncertainty_j)
        self.assertEqual(dense_70b.energy.uncertainty_semantics, "analytical_scenario_envelope_non_metrological")
        self.assertFalse(dense_70b.is_statistical_confidence_interval)
        self.assertFalse(dense_70b.is_metrological_uncertainty)
        self.assertTrue(len(dense_70b.undocumented_parameters) > 0)

        self.assertAlmostEqual(
            dense_70b.it_energy_j + dense_70b.pue_overhead_j,
            dense_70b.total_energy_j,
            places=6,
        )
        self.assertAlmostEqual(
            dense_70b.prefill_energy_j + dense_70b.decode_energy_j,
            dense_70b.total_energy_j,
            places=6,
        )
        self.assertLessEqual(dense_70b.range_min_j, dense_70b.total_energy_j)
        self.assertGreaterEqual(dense_70b.range_max_j, dense_70b.total_energy_j)
        self.assertAlmostEqual(
            dense_70b.scenario_envelope_semi_width_j,
            0.5 * (dense_70b.range_max_j - dense_70b.range_min_j),
            places=6,
        )

        # Algebraic coherence between phase power, duration, batch size, and IT energy
        assert (
            dense_70b.prefill_power_w is not None
            and dense_70b.decode_power_w is not None
            and dense_70b.prefill_time_s is not None
            and dense_70b.decode_time_s is not None
        )
        self.assertAlmostEqual(
            (dense_70b.prefill_power_w * dense_70b.prefill_time_s + dense_70b.decode_power_w * dense_70b.decode_time_s)
            / dense_70b.batch_size,
            dense_70b.it_energy_j,
            places=6,
        )

        # MoE probabilistic routing awareness (Mixtral-8x7B: E=8, k=2)
        moe_b1 = estimate_roofline_cloud_energy(
            model_name="mistralai/Mixtral-8x7B-Instruct-v0.1",
            prompt_tokens=512,
            completion_tokens=256,
            gpu_id="H100_SXM",
            batch_size=1,
            pue_override=1.20,
        )
        moe_b4 = estimate_roofline_cloud_energy(
            model_name="mistralai/Mixtral-8x7B-Instruct-v0.1",
            prompt_tokens=512,
            completion_tokens=256,
            gpu_id="H100_SXM",
            batch_size=4,
            pue_override=1.20,
        )
        self.assertEqual(moe_b1.status, "ok")
        self.assertTrue(moe_b1.is_moe)
        assert moe_b1.total_energy_j is not None
        self.assertLess(moe_b1.total_energy_j, dense_70b.total_energy_j)
        self.assertAlmostEqual(moe_b1.moe_expected_experts_decode or 0.0, 2.0, places=6)
        self.assertGreater(moe_b4.moe_expected_experts_decode or 0.0, 2.0)
        self.assertLess(moe_b4.moe_expected_experts_decode or 0.0, 8.0)
        self.assertIn("moe_routing_skew_and_expert_load_imbalance_unobserved_uniform_assumed", moe_b1.undocumented_parameters)

        # Single-token decode with zero prompt must still account for new KV write traffic
        decode_only = estimate_roofline_cloud_energy(
            model_name="meta-llama/Llama-3.1-8B-Instruct",
            prompt_tokens=0,
            completion_tokens=1,
            gpu_id="H100_SXM",
        )
        self.assertGreater(decode_only.decode_kv_bytes or 0.0, 0.0)

        # Longer output context grows energy via causal prefill + KV cache reads/writes
        short_ctx = estimate_roofline_cloud_energy(
            model_name="meta-llama/Llama-3.1-8B-Instruct",
            prompt_tokens=128,
            completion_tokens=64,
        )
        long_ctx = estimate_roofline_cloud_energy(
            model_name="meta-llama/Llama-3.1-8B-Instruct",
            prompt_tokens=8192,
            completion_tokens=64,
        )
        assert (
            short_ctx.total_energy_j is not None
            and long_ctx.total_energy_j is not None
            and short_ctx.prefill_energy_j is not None
            and long_ctx.prefill_energy_j is not None
            and short_ctx.decode_energy_j is not None
            and long_ctx.decode_energy_j is not None
        )
        self.assertGreater(long_ctx.total_energy_j, short_ctx.total_energy_j * 1.5)
        self.assertGreater(long_ctx.prefill_energy_j, short_ctx.prefill_energy_j * 10.0)
        self.assertGreater(long_ctx.decode_energy_j, short_ctx.decode_energy_j)

    def test_orchestrator_tier_cascade_and_fail_closed(self) -> None:
        # Tier 2 selects Roofline for open-weight model
        orch = CloudEnergyOrchestrator(
            ecologits_estimator=EcoloCloudEstimator(
                backend=lambda *_a: {"status": "unavailable", "reason": "not_installed"}
            )
        )
        res_t2 = orch.estimate(
            CloudEstimationRequest(
                provider="huggingface",
                model_name="meta-llama/Llama-3.3-70B-Instruct",
                prompt_tokens=200,
                completion_tokens=100,
            )
        )
        self.assertEqual(res_t2.status, "QUALIFIED")
        self.assertEqual(res_t2.qualification_status, "QUALIFIED")
        self.assertEqual(res_t2.estimation_nature, "analytical_roofline_model")
        self.assertEqual(res_t2.kind, "modelled")
        self.assertFalse(res_t2.is_direct_measurement)
        self.assertEqual(res_t2.tier, "tier_2_roofline_analytical")
        self.assertIsNotNone(res_t2.total_energy_j)
        self.assertIsNotNone(res_t2.it_energy_j)
        self.assertIsNotNone(res_t2.pue_overhead_j)
        self.assertIsNone(res_t2.uncertainty_j)
        self.assertIsNotNone(res_t2.scenario_envelope_semi_width_j)

        # Tier 5 fails closed for proprietary model when no Tier 1/3/4 matches
        res_t5 = orch.estimate(
            CloudEstimationRequest(
                provider="openai",
                model_name="gpt-4o",
                prompt_tokens=200,
                completion_tokens=100,
            )
        )
        self.assertEqual(res_t5.status, "UNAVAILABLE")
        self.assertEqual(res_t5.qualification_status, "UNAVAILABLE")
        self.assertEqual(res_t5.kind, "unavailable")
        self.assertEqual(res_t5.estimation_nature, "unavailable")
        self.assertEqual(res_t5.tier, "tier_5_unavailable")
        self.assertIsNone(res_t5.total_energy_j)
        self.assertIsNone(res_t5.energy)
        self.assertEqual(len(res_t5.tier_audit_trail), 5)

        # Tier 1 overrides Tier 2 when verified calibrated empirical entry matches
        emp_entry = EmpiricalCloudLookupEntry(
            entry_id="lab-h100-llama8b-v1",
            provider="huggingface",
            model_id="meta-llama/Llama-3.1-8B-Instruct",
            gpu_id="H100_SXM",
            quantization="bf16",
            it_energy_per_output_token_j=0.25,
            it_energy_per_prompt_token_j=0.02,
            pue=1.15,
            range_rel_half_width=0.10,
            batch_policy="steady_state_b32",
            provenance=ParameterProvenance(
                parameter_set_id="lab-h100-llama8b-v1",
                source_type="calibrated_empirical",
                calibration_scope="1x H100 SXM5 vLLM batch=32",
            ),
        )
        orch_t1 = CloudEnergyOrchestrator(
            empirical_entries={("huggingface", "meta-llama/Llama-3.1-8B-Instruct", "H100_SXM"): emp_entry}
        )
        res_t1 = orch_t1.estimate(
            CloudEstimationRequest(
                provider="huggingface",
                model_name="meta-llama/Llama-3.1-8B-Instruct",
                prompt_tokens=100,
                completion_tokens=40,
                gpu_id="H100_SXM",
            )
        )
        self.assertEqual(res_t1.tier, "tier_1_calibrated_empirical")
        self.assertEqual(res_t1.estimation_nature, "empirical_lookup_model")
        self.assertAlmostEqual(res_t1.it_energy_j or 0.0, 100 * 0.02 + 40 * 0.25, places=6)
        self.assertAlmostEqual(res_t1.total_energy_j or 0.0, 12.0 * 1.15, places=6)

        # Tier 3 selects EcoLogits when Tier 1/2 skip and EcoLogits backend succeeds
        orch_t3 = CloudEnergyOrchestrator(
            ecologits_estimator=EcoloCloudEstimator(
                backend=lambda *_a: {
                    "status": "ok",
                    "energy_j": 18.0,
                    "range_min_j": 14.0,
                    "range_max_j": 22.0,
                    "it_energy_j": 15.0,
                    "pue": 1.2,
                }
            )
        )
        res_t3 = orch_t3.estimate(
            CloudEstimationRequest(
                provider="openai",
                model_name="gpt-4o",
                prompt_tokens=100,
                completion_tokens=80,
                duration_s=1.5,
            )
        )
        self.assertEqual(res_t3.tier, "tier_3_ecologits")
        self.assertEqual(res_t3.estimation_nature, "external_parametric_model")
        self.assertAlmostEqual(res_t3.total_energy_j or 0.0, 18.0, places=6)
        self.assertAlmostEqual(res_t3.uncertainty_j or 0.0, 4.0, places=6)

        # Tier 4 triggers caller-supplied SweetSpot fitted curve when Tiers 1-3 miss
        pts = [
            CalibrationPoint(ni, no, 0.05 * no + 0.01 * ni + 2.0)
            for ni in (50, 200, 500)
            for no in (20, 100, 300)
        ]
        fitted = fit_sweetspot_model(pts, ridge_lambda=1e-9)
        orch_t4 = CloudEnergyOrchestrator(
            ecologits_estimator=EcoloCloudEstimator(backend=lambda *_a: {"status": "unavailable"}),
            parametric_sweetspot_estimators={"custom-proprietary-x": SweetSpotEstimator(fitted, pue=1.1)},
        )
        res_t4 = orch_t4.estimate(
            CloudEstimationRequest(
                provider="custom",
                model_name="custom-proprietary-x",
                prompt_tokens=200,
                completion_tokens=100,
            )
        )
        self.assertEqual(res_t4.tier, "tier_4_parametric_documented")
        self.assertEqual(res_t4.status, "QUALIFIED")
        self.assertEqual(res_t4.estimation_nature, "caller_parametric_model")
        self.assertGreater(res_t4.total_energy_j or 0.0, 0.0)

    def test_orchestrator_uniform_input_and_output_validation_rejects_invalid_values(self) -> None:
        emp_entry = EmpiricalCloudLookupEntry(
            entry_id="lab-h100-llama8b-v1",
            provider="huggingface",
            model_id="meta-llama/Llama-3.1-8B-Instruct",
            gpu_id="H100_SXM",
            quantization="bf16",
            it_energy_per_output_token_j=0.25,
            it_energy_per_prompt_token_j=0.02,
            pue=1.15,
            range_rel_half_width=0.10,
            batch_policy="steady_state_b32",
            provenance=ParameterProvenance(
                parameter_set_id="lab-h100-llama8b-v1",
                source_type="calibrated_empirical",
                calibration_scope="1x H100 SXM5",
            ),
        )
        orch = CloudEnergyOrchestrator(
            empirical_entries={("huggingface", "meta-llama/Llama-3.1-8B-Instruct", "H100_SXM"): emp_entry}
        )
        invalid_requests = [
            # Tier 1 pue_override < 1.0, NaN, inf
            CloudEstimationRequest("huggingface", "meta-llama/Llama-3.1-8B-Instruct", 100, 40, gpu_id="H100_SXM", pue_override=0.8),
            CloudEstimationRequest("huggingface", "meta-llama/Llama-3.1-8B-Instruct", 100, 40, gpu_id="H100_SXM", pue_override=float("nan")),
            CloudEstimationRequest("huggingface", "meta-llama/Llama-3.1-8B-Instruct", 100, 40, gpu_id="H100_SXM", pue_override=float("inf")),
            # Negative / zero tokens, batch_size, duration_s, tp_override, dtype_bytes_override, booleans
            CloudEstimationRequest("huggingface", "meta-llama/Llama-3.1-8B-Instruct", -10, 40),
            CloudEstimationRequest("huggingface", "meta-llama/Llama-3.1-8B-Instruct", 0, 0),
            CloudEstimationRequest("huggingface", "meta-llama/Llama-3.1-8B-Instruct", 100, 40, batch_size=0),
            CloudEstimationRequest("huggingface", "meta-llama/Llama-3.1-8B-Instruct", 100, 40, duration_s=-1.0),
            CloudEstimationRequest("huggingface", "meta-llama/Llama-3.1-8B-Instruct", 100, 40, duration_s=float("nan")),
            CloudEstimationRequest("huggingface", "meta-llama/Llama-3.1-8B-Instruct", 100, 40, tp_override=0),
            CloudEstimationRequest("huggingface", "meta-llama/Llama-3.1-8B-Instruct", 100, 40, dtype_bytes_override=-2.0),
            CloudEstimationRequest("huggingface", "meta-llama/Llama-3.1-8B-Instruct", True, 40),  # type: ignore[arg-type]
        ]
        for bad_req in invalid_requests:
            res = orch.estimate(bad_req)
            self.assertEqual(res.status, "UNAVAILABLE")
            self.assertEqual(res.qualification_status, "UNAVAILABLE")
            self.assertEqual(res.kind, "unavailable")
            self.assertEqual(res.estimation_nature, "unavailable")
            self.assertIsNone(res.total_energy_j)
            self.assertIsNone(res.energy)
            self.assertTrue((res.unavailable_reason or "").startswith("invalid_request_parameters:"))

        # Post-estimation physical guard rejects negative/impossible backend output
        bad_eco_orch = CloudEnergyOrchestrator(
            ecologits_estimator=EcoloCloudEstimator(
                backend=lambda *_a: {"status": "ok", "energy_j": -12.0, "it_energy_j": 10.0, "pue": 1.2}
            )
        )
        bad_out = bad_eco_orch.estimate(
            CloudEstimationRequest("openai", "gpt-4o", 50, 50, duration_s=1.0)
        )
        self.assertEqual(bad_out.status, "UNAVAILABLE")
        self.assertIsNone(bad_out.total_energy_j)

    def test_orchestrator_enforces_physical_energy_conservation_identities(self) -> None:
        # 1) Direct unit checks on _is_physically_valid_output()
        ok, err = _is_physically_valid_output(
            total_energy_j=18.0,
            it_energy_j=15.0,
            pue=1.2,
            pue_overhead_j=3.0,
            prefill_energy_j=6.0,
            decode_energy_j=12.0,
            range_min_j=15.0,
            range_max_j=21.0,
            uncertainty_j=3.0,
        )
        self.assertTrue(ok)
        self.assertIsNone(err)

        # Tiny floating-point rounding drift within tolerance is accepted
        ok_tol, err_tol = _is_physically_valid_output(
            total_energy_j=18.0 + 1e-7,
            it_energy_j=15.0,
            pue=1.2,
            pue_overhead_j=3.0,
            prefill_energy_j=6.0,
            decode_energy_j=12.0,
        )
        self.assertTrue(ok_tol)
        self.assertIsNone(err_tol)

        # Violates E_total = E_IT * PUE (18.0 != 15.0 * 1.5 = 22.5)
        ok_pue, err_pue = _is_physically_valid_output(
            total_energy_j=18.0,
            it_energy_j=15.0,
            pue=1.5,
            pue_overhead_j=3.0,
        )
        self.assertFalse(ok_pue)
        self.assertEqual(err_pue, "total_energy_j_inconsistent_with_it_energy_times_pue")

        # Violates E_PUE = E_total - E_IT (5.0 != 18.0 - 15.0 = 3.0)
        ok_ov, err_ov = _is_physically_valid_output(
            total_energy_j=18.0,
            it_energy_j=15.0,
            pue=1.2,
            pue_overhead_j=5.0,
        )
        self.assertFalse(ok_ov)
        self.assertEqual(err_ov, "pue_overhead_j_inconsistent_with_total_minus_it_energy")

        # Violates E_PUE = E_total * (1 - 1/PUE) when it_energy_j is omitted
        ok_ov_no_it, err_ov_no_it = _is_physically_valid_output(
            total_energy_j=18.0,
            pue=1.2,
            pue_overhead_j=4.5,
        )
        self.assertFalse(ok_ov_no_it)
        self.assertEqual(err_ov_no_it, "pue_overhead_j_inconsistent_with_total_and_pue")

        # Violates E_prefill + E_decode = E_total (e.g., phases missing PUE: 5.0 + 10.0 = 15.0 != 18.0)
        ok_phase_low, err_phase_low = _is_physically_valid_output(
            total_energy_j=18.0,
            it_energy_j=15.0,
            pue=1.2,
            pue_overhead_j=3.0,
            prefill_energy_j=5.0,
            decode_energy_j=10.0,
        )
        self.assertFalse(ok_phase_low)
        self.assertEqual(err_phase_low, "phase_energy_sum_inconsistent_with_total_energy_j")

        # Violates E_prefill + E_decode = E_total (over-summed: 10.0 + 10.0 = 20.0 != 18.0)
        ok_phase_high, err_phase_high = _is_physically_valid_output(
            total_energy_j=18.0,
            it_energy_j=15.0,
            pue=1.2,
            pue_overhead_j=3.0,
            prefill_energy_j=10.0,
            decode_energy_j=10.0,
        )
        self.assertFalse(ok_phase_high)
        self.assertEqual(err_phase_high, "phase_energy_sum_inconsistent_with_total_energy_j")

        # Single phase exceeding E_total
        ok_single, err_single = _is_physically_valid_output(
            total_energy_j=18.0,
            prefill_energy_j=20.0,
        )
        self.assertFalse(ok_single)
        self.assertEqual(err_single, "prefill_energy_j_exceeds_total_energy_j")

        # 2) End-to-end Tier 3 rejection when positive values violate E_total = E_IT * PUE
        #    (must fail closed even if pue_override is supplied)
        inconsistent_eco_pue = CloudEnergyOrchestrator(
            ecologits_estimator=EcoloCloudEstimator(
                backend=lambda *_a: {
                    "status": "ok",
                    "energy_j": 25.0,
                    "it_energy_j": 15.0,
                    "pue": 1.2,
                    "pue_overhead_j": 10.0,
                }
            )
        )
        for pue_ovr in (None, 1.3):
            res_bad_pue = inconsistent_eco_pue.estimate(
                CloudEstimationRequest("openai", "gpt-4o", 50, 50, duration_s=1.0, pue_override=pue_ovr)
            )
            self.assertEqual(res_bad_pue.status, "UNAVAILABLE")
            self.assertIsNone(res_bad_pue.total_energy_j)
            self.assertTrue(
                any(
                    "total_energy_j_inconsistent_with_it_energy_times_pue" in entry.reason
                    for entry in res_bad_pue.tier_audit_trail
                )
            )

        # 3) End-to-end Tier 3 rejection when positive values violate E_PUE = E_total - E_IT
        inconsistent_eco_ov = CloudEnergyOrchestrator(
            ecologits_estimator=EcoloCloudEstimator(
                backend=lambda *_a: {
                    "status": "ok",
                    "energy_j": 18.0,
                    "it_energy_j": 15.0,
                    "pue": 1.2,
                    "pue_overhead_j": 5.0,
                }
            )
        )
        res_bad_ov = inconsistent_eco_ov.estimate(
            CloudEstimationRequest("openai", "gpt-4o", 50, 50, duration_s=1.0)
        )
        self.assertEqual(res_bad_ov.status, "UNAVAILABLE")
        self.assertTrue(
            any(
                "pue_overhead_j_inconsistent_with_total_minus_it_energy" in entry.reason
                for entry in res_bad_ov.tier_audit_trail
            )
        )

        # 4) End-to-end Tier 2 rejection when phase energies omit PUE (E_prefill + E_decode != E_total)
        class _BrokenPhaseRoofline(RooflineCloudEstimator):
            def estimate_detailed(self, **kwargs):  # type: ignore[override]
                real = super().estimate_detailed(**kwargs)
                assert real.prefill_energy_j is not None and real.decode_energy_j is not None
                assert real.pue is not None
                # Deliberately strip PUE from phase energies to break E_prefill + E_decode == E_total
                return dc_replace(
                    real,
                    prefill_energy_j=real.prefill_energy_j / real.pue,
                    decode_energy_j=real.decode_energy_j / real.pue,
                )

        orch_bad_phase = CloudEnergyOrchestrator(
            roofline_estimator=_BrokenPhaseRoofline(),
            ecologits_estimator=EcoloCloudEstimator(backend=lambda *_a: {"status": "unavailable"}),
        )
        res_bad_phase = orch_bad_phase.estimate(
            CloudEstimationRequest(
                provider="huggingface",
                model_name="meta-llama/Llama-3.3-70B-Instruct",
                prompt_tokens=128,
                completion_tokens=64,
            )
        )
        self.assertEqual(res_bad_phase.status, "UNAVAILABLE")
        self.assertIsNone(res_bad_phase.total_energy_j)
        self.assertTrue(
            any(
                "phase_energy_sum_inconsistent_with_total_energy_j" in entry.reason
                for entry in res_bad_phase.tier_audit_trail
            )
        )

        # 5) Valid pue_override on Tier 3 preserves conservation identities and syncs EnergyQuantity
        valid_eco_orch = CloudEnergyOrchestrator(
            ecologits_estimator=EcoloCloudEstimator(
                backend=lambda *_a: {
                    "status": "ok",
                    "energy_j": 18.0,
                    "range_min_j": 14.0,
                    "range_max_j": 22.0,
                    "it_energy_j": 15.0,
                    "pue": 1.2,
                }
            )
        )
        res_ovr = valid_eco_orch.estimate(
            CloudEstimationRequest("openai", "gpt-4o", 50, 50, duration_s=1.0, pue_override=1.4)
        )
        self.assertEqual(res_ovr.status, "QUALIFIED")
        self.assertAlmostEqual(res_ovr.total_energy_j or 0.0, 21.0, places=6)
        self.assertAlmostEqual(res_ovr.it_energy_j or 0.0, 15.0, places=6)
        self.assertAlmostEqual(res_ovr.pue_overhead_j or 0.0, 6.0, places=6)
        self.assertIsNotNone(res_ovr.energy)
        self.assertAlmostEqual(res_ovr.energy.joules, 21.0, places=6)

    def test_cli_cloud_estimate_subcommand_json_output(self) -> None:
        buf = io.StringIO()
        with redirect_stdout(buf):
            rc = cli_main([
                "cloud-estimate",
                "--provider", "huggingface",
                "--model", "meta-llama/Llama-3.3-70B-Instruct",
                "--prompt-tokens", "120",
                "--completion-tokens", "60",
            ])
        self.assertEqual(rc, 0)
        payload = json.loads(buf.getvalue())
        self.assertEqual(payload["status"], "QUALIFIED")
        self.assertEqual(payload["qualification_status"], "QUALIFIED")
        self.assertEqual(payload["estimation_nature"], "analytical_roofline_model")
        self.assertEqual(payload["tier"], "tier_2_roofline_analytical")
        self.assertGreater(payload["total_energy_j"], 0.0)

    def test_alias_boundary_fp8_tp_divisibility_and_empirical_filters(self) -> None:
        # Substring/suffix collision without delimiter must fail closed
        arch_bad, reason_bad = resolve_model_architecture("xllama-3.3-70b")
        self.assertIsNone(arch_bad)
        self.assertIsNotNone(reason_bad)

        # Llama-3.3-70B (n_kv_heads=8) on H100 80GB BF16 requires >= 3 GPUs for VRAM -> must round to valid TP=4
        llama_70b = estimate_roofline_cloud_energy(
            model_name="meta-llama/Llama-3.3-70B-Instruct",
            prompt_tokens=256,
            completion_tokens=128,
            gpu_id="H100_SXM",
            dtype_bytes_override=2.0,
        )
        self.assertEqual(llama_70b.status, "ok")
        self.assertEqual(llama_70b.tp, 4)

        # Explicit invalid TP=3 that does not divide n_kv_heads=8 must fail closed
        llama_bad_tp = estimate_roofline_cloud_energy(
            model_name="meta-llama/Llama-3.3-70B-Instruct",
            prompt_tokens=256,
            completion_tokens=128,
            gpu_id="H100_SXM",
            tp_override=3,
        )
        self.assertEqual(llama_bad_tp.status, "unavailable")

        # FP8 on H100 uses higher peak_fp8_tflops -> faster prefill than BF16
        llama_fp8 = estimate_roofline_cloud_energy(
            model_name="meta-llama/Llama-3.3-70B-Instruct",
            prompt_tokens=2048,
            completion_tokens=64,
            gpu_id="H100_SXM",
            tp_override=4,
            dtype_bytes_override=1.0,
        )
        llama_bf16 = estimate_roofline_cloud_energy(
            model_name="meta-llama/Llama-3.3-70B-Instruct",
            prompt_tokens=2048,
            completion_tokens=64,
            gpu_id="H100_SXM",
            tp_override=4,
            dtype_bytes_override=2.0,
        )
        assert llama_fp8.prefill_time_s is not None and llama_bf16.prefill_time_s is not None
        self.assertLess(llama_fp8.prefill_time_s, llama_bf16.prefill_time_s)

        # Empirical lookup respects quantization & batch_policy filters
        emp_bf16 = EmpiricalCloudLookupEntry(
            entry_id="lab-h100-bf16",
            provider="huggingface",
            model_id="meta-llama/Llama-3.1-8B-Instruct",
            gpu_id="H100_SXM",
            quantization="bf16",
            it_energy_per_output_token_j=0.25,
            it_energy_per_prompt_token_j=0.02,
            pue=1.15,
            range_rel_half_width=0.10,
            batch_policy="steady_state_b32",
            provenance=ParameterProvenance(
                parameter_set_id="lab-h100-bf16",
                source_type="calibrated_empirical",
                calibration_scope="1x H100 SXM5",
            ),
        )
        orch = CloudEnergyOrchestrator(
            empirical_entries={("huggingface", "meta-llama/Llama-3.1-8B-Instruct", "H100_SXM"): emp_bf16},
            ecologits_estimator=EcoloCloudEstimator(backend=lambda *_a: {"status": "unavailable"}),
        )
        # Mismatched quantization must skip Tier 1 and fall through to Tier 2 Roofline
        res_mismatch = orch.estimate(
            CloudEstimationRequest(
                provider="huggingface",
                model_name="meta-llama/Llama-3.1-8B-Instruct",
                prompt_tokens=100,
                completion_tokens=40,
                gpu_id="H100_SXM",
                quantization="fp8",
            )
        )
        self.assertEqual(res_mismatch.tier, "tier_2_roofline_analytical")


if __name__ == "__main__":
    unittest.main()
