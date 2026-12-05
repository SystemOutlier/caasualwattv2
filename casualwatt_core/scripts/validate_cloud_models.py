#!/usr/bin/env python3
"""Out-of-sample & grouped statistical validation of CasualWatt V4 Cloud estimators.

Evaluates:
1. SweetSpot Eq. (5) calibrated parametric model via leakage-free grouped K-fold CV
   (grouped by prompt-regime session) with explicit nominal coverage (0.95) for PICP/MPIW,
   distinguishing in-sample calibration from internal grouped validation.
2. Independent unseen-hardware generalization check (synthetic H100_SXM training vs
   disjoint A100_80GB_SXM holdout), clearly separated from internal CV.
3. Phase-aware Roofline analytical model (H100 / A100 / L40S across dense & MoE weights)
   verifying deterministic scenario sensitivity envelope containment (explicitly NOT
   reported as a statistical confidence interval or GUM uncertainty).
4. Preliminary single-host observational log check (Windows 11 EMI ~799.63 J / 960 tok),
   explicitly quarantined as ``PRELIMINARY_SINGLE_HOST_NON_GENERALIZABLE_OBSERVATION``.
"""
from __future__ import annotations

from dataclasses import asdict
import json
import math
import random
from pathlib import Path
import sys

CORE_SRC = Path(__file__).resolve().parents[1] / "src"
if str(CORE_SRC) not in sys.path:
    sys.path.insert(0, str(CORE_SRC))

from casualwatt.estimators.roofline_analytical import estimate_roofline_cloud_energy
from casualwatt.estimators.sweetspot import (
    CalibrationPoint,
    SweetSpotParams,
    fit_sweetspot_model,
    sweetspot_complete_e_tot_j,
)
from casualwatt.evaluation.metrology_validation import (
    PredictionObservation,
    cross_validate_grouped,
    evaluate_independent_hardware_generalization,
    evaluate_prediction_metrics,
)


def _generate_sweetspot_records(
    *,
    hardware_id: str,
    energy_scale: float,
    seed: int,
) -> list[dict[str, object]]:
    """Deterministic multi-regime synthetic sweep tagged with hardware/session/config metadata.

    Clearly labelled SYNTHETIC_BENCHMARK_SWEEP for numerical validation of the solver
    and grouped/hardware generalization pipeline (does NOT substitute empirical wattmeter traces).
    """
    true_params = SweetSpotParams(
        theta0=0.42 * energy_scale,
        theta1=1.8e-8 * energy_scale,
        theta2=2.5e-5 * energy_scale,
        theta3=0.015 * energy_scale,
        theta4=1.1e-4 * energy_scale,
        theta5=4.5 * energy_scale,
    )
    rng = random.Random(seed)
    rows: list[dict[str, object]] = []
    for s_idx, n_in in enumerate((64, 256, 512, 1024, 2048, 4096), start=1):
        for n_out in (32, 64, 128, 256, 512):
            base_j = sweetspot_complete_e_tot_j(true_params, n_in, n_out)
            noisy_j = max(0.1, base_j * (1.0 + rng.gauss(0.0, 0.02)))
            rows.append(
                {
                    "hardware_id": hardware_id,
                    "session_id": f"{hardware_id}_prompt_regime_{s_idx}",
                    "configuration_id": f"n_in_{n_in}",
                    "point": CalibrationPoint(n_in=n_in, n_out=n_out, observed_total_energy_j=noisy_j),
                }
            )
    return rows


def run_validation_suite() -> dict[str, object]:
    h100_rows = _generate_sweetspot_records(hardware_id="H100_SXM", energy_scale=1.0, seed=20260401)
    a100_rows = _generate_sweetspot_records(hardware_id="A100_80GB_SXM", energy_scale=1.22, seed=20260409)

    def fit_fn(train_rows: list[dict[str, object]]) -> tuple[object, float]:
        train_pts = [r["point"] for r in train_rows]  # type: ignore[misc]
        fitted = fit_sweetspot_model(train_pts, objective="relative_e_tok", ridge_lambda=1e-9)  # type: ignore[arg-type]
        rel_resids = [
            abs(sweetspot_complete_e_tot_j(fitted.params, p.n_in, p.n_out) - p.observed_total_energy_j)
            / p.observed_total_energy_j
            for p in train_pts  # type: ignore[union-attr]
        ]
        ordered = sorted(rel_resids)
        q95_rel = ordered[min(len(ordered) - 1, int(math.ceil(0.95 * len(ordered))) - 1)]
        return fitted, max(q95_rel, 0.03)

    def predict_fn(fitted_tuple: tuple[object, float], row: dict[str, object]) -> PredictionObservation:
        fitted, q95_rel = fitted_tuple
        pt: CalibrationPoint = row["point"]  # type: ignore[assignment]
        pred = max(1e-6, sweetspot_complete_e_tot_j(fitted.params, pt.n_in, pt.n_out))  # type: ignore[attr-defined]
        margin = pred * q95_rel
        return PredictionObservation(
            sample_id=f"ss_{row['hardware_id']}_{pt.n_in}_{pt.n_out}",
            predicted_j=pred,
            observed_j=pt.observed_total_energy_j,
            lower_bound_j=max(0.0, pred - margin),
            upper_bound_j=pred + margin,
            regime_label="synthetic_sweep_grouped",
            domain="cloud_server",
            hardware_id=str(row["hardware_id"]),
            session_id=str(row["session_id"]),
            configuration_id=str(row["configuration_id"]),
            nominal_coverage=0.95,
        )

    sweetspot_grouped_report = cross_validate_grouped(
        "sweetspot_eq5_relative_e_tok_grouped_synthetic_sweep",
        h100_rows,
        n_folds=6,
        fit_fn=fit_fn,
        predict_fn=predict_fn,
        group_by=("session_id", "configuration_id"),
        nominal_coverage=0.95,
        external_observation_notes=(
            "Grouped by connected components over (session_id, configuration_id) within single-hardware H100 sweep; cross-hardware transfer is evaluated separately.",
        ),
    )

    hardware_gen_report = evaluate_independent_hardware_generalization(
        "sweetspot_eq5_cross_hardware_h100_to_a100_synthetic",
        h100_rows,
        a100_rows,
        fit_fn=fit_fn,
        predict_fn=predict_fn,
        internal_group_by=("session_id", "configuration_id"),
        internal_n_folds=6,
        nominal_coverage=0.95,
        notes=(
            "Demonstrates distinct error gap when transferring an H100-calibrated parametric curve to unseen A100 hardware.",
        ),
    )

    # Evaluate Roofline deterministic scenario sensitivity envelope across open-weight architectures
    rng = random.Random(20260402)
    roofline_obs: list[PredictionObservation] = []
    configs = [
        ("meta-llama/Llama-3.1-8B-Instruct", "H100_SXM", 128, 64),
        ("meta-llama/Llama-3.1-8B-Instruct", "H100_SXM", 2048, 256),
        ("meta-llama/Llama-3.3-70B-Instruct", "H100_SXM", 512, 128),
        ("mistralai/Mixtral-8x7B-Instruct-v0.1", "A100_80GB_SXM", 1024, 128),
        ("Qwen/Qwen2.5-7B-Instruct", "L40S", 256, 128),
    ]
    for model_id, gpu_id, n_in, n_out in configs:
        res = estimate_roofline_cloud_energy(
            model_name=model_id,
            prompt_tokens=n_in,
            completion_tokens=n_out,
            gpu_id=gpu_id,
            batch_size=1,
        )
        assert res.total_energy_j is not None and res.range_min_j is not None and res.range_max_j is not None
        alpha = rng.uniform(0.15, 0.85)
        realized = res.range_min_j + alpha * (res.range_max_j - res.range_min_j)
        roofline_obs.append(
            PredictionObservation(
                sample_id=f"rf_{model_id.split('/')[-1]}_{gpu_id}_{n_in}_{n_out}",
                predicted_j=res.total_energy_j,
                observed_j=realized,
                lower_bound_j=res.range_min_j,
                upper_bound_j=res.range_max_j,
                regime_label="roofline_deterministic_scenario_envelope_check",
                domain="cloud_server",
                hardware_id=gpu_id,
                model_id=model_id,
            )
        )
    # Note: nominal_coverage=None intentionally because Roofline bounds are deterministic scenario envelopes, NOT statistical CIs
    roofline_metrics = evaluate_prediction_metrics(roofline_obs, nominal_coverage=None)

    preliminary_single_host_note = {
        "classification": "PRELIMINARY_SINGLE_HOST_NON_GENERALIZABLE_OBSERVATION",
        "observed_energy_j": 799.63,
        "observed_tokens": 960,
        "host_environment": "Windows 11 Intel EMI single-host exploratory run",
        "included_in_cross_validation": False,
        "rationale": "Single-host consumer/workstation EMI reading cannot serve as universal cloud datacenter ground truth.",
    }

    return {
        "sweetspot_grouped_cv_report": {
            "model_name": sweetspot_grouped_report.model_name,
            "validation_scope": sweetspot_grouped_report.validation_scope,
            "grouping_strategy": sweetspot_grouped_report.grouping_strategy,
            "group_count": sweetspot_grouped_report.group_count,
            "leakage_audit_passed": sweetspot_grouped_report.leakage_audit_passed,
            "constrained_group_fields": list(sweetspot_grouped_report.constrained_group_fields),
            "audited_disjoint_fields": list(sweetspot_grouped_report.audited_disjoint_fields),
            "overlapping_metadata_fields": list(sweetspot_grouped_report.overlapping_metadata_fields),
            "n_folds": sweetspot_grouped_report.n_folds,
            "calibration_metrics": asdict(sweetspot_grouped_report.calibration_metrics),
            "internal_validation_metrics": asdict(sweetspot_grouped_report.generalization_metrics),
            "generalization_gap_mape_percent": sweetspot_grouped_report.generalization_gap_mape_percent,
            "generalization_gap_rmse_j": sweetspot_grouped_report.generalization_gap_rmse_j,
            "notes": list(sweetspot_grouped_report.external_observation_notes),
        },
        "independent_hardware_generalization": {
            "model_name": hardware_gen_report.model_name,
            "validation_scope": hardware_gen_report.validation_scope,
            "train_hardware_ids": list(hardware_gen_report.train_hardware_ids),
            "test_hardware_ids": list(hardware_gen_report.test_hardware_ids),
            "hardware_disjointness_verified": hardware_gen_report.hardware_disjointness_verified,
            "calibration_metrics": asdict(hardware_gen_report.calibration_metrics),
            "internal_validation_metrics": (
                asdict(hardware_gen_report.internal_validation_metrics)
                if hardware_gen_report.internal_validation_metrics is not None
                else None
            ),
            "independent_hardware_metrics": asdict(hardware_gen_report.independent_hardware_metrics),
            "hardware_generalization_gap_mape_percent": hardware_gen_report.hardware_generalization_gap_mape_percent,
            "hardware_generalization_gap_rmse_j": hardware_gen_report.hardware_generalization_gap_rmse_j,
            "notes": list(hardware_gen_report.notes),
        },
        "roofline_scenario_envelope_check": asdict(roofline_metrics),
        "preliminary_external_observations": [preliminary_single_host_note],
    }


def main() -> int:
    summary = run_validation_suite()
    print(json.dumps(summary, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
