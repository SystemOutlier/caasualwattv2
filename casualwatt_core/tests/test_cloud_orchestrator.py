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
        assert dense_70b.uncertainty_semi_width_j is not None

        self.assertEqual(dense_70b.energy.kind, EnergyKind.MODELLED)
        self.assertEqual(dense_70b.energy.domain, "cloud_server")
        self.assertFalse(dense_70b.energy.qualified_for_gum)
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
            dense_70b.uncertainty_semi_width_j,
            0.5 * (dense_70b.range_max_j - dense_70b.range_min_j),
            places=6,
        )

        # MoE active parameters awareness (Mixtral-8x7B 12.9B active vs Llama-70B 70.6B dense)
        moe = estimate_roofline_cloud_energy(
            model_name="mistralai/Mixtral-8x7B-Instruct-v0.1",
            prompt_tokens=512,
            completion_tokens=256,
            gpu_id="H100_SXM",
            pue_override=1.20,
        )
        self.assertEqual(moe.status, "ok")
        self.assertTrue(moe.is_moe)
        assert moe.total_energy_j is not None
        self.assertLess(moe.total_energy_j, dense_70b.total_energy_j)

        # Longer output context grows energy super-linearly slightly or faster per token via KV cache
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
        self.assertEqual(res_t2.tier, "tier_2_roofline_analytical")
        self.assertIsNotNone(res_t2.total_energy_j)
        self.assertIsNotNone(res_t2.it_energy_j)
        self.assertIsNotNone(res_t2.pue_overhead_j)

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
        self.assertGreater(res_t4.total_energy_j or 0.0, 0.0)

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
        self.assertEqual(payload["tier"], "tier_2_roofline_analytical")
        self.assertGreater(payload["total_energy_j"], 0.0)


if __name__ == "__main__":
    unittest.main()
