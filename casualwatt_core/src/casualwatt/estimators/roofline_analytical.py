"""Phase-aware and MoE-aware analytical Roofline cloud energy estimator.

Separates inference into Prefill (causal FlashAttention + dense/MoE GEMMs) and
Decode (autoregressive HBM weight + KV-cache reads/writes), accounts for sparse
MoE active vs shared vs routed expert parameters via exact uniform-routing
occupancy expectation, couples GPU dynamic power continuously to achieved
compute/memory utilization (no discontinuous step constants and no arbitrary
0.90/1.10 multipliers), and derives an explicit non-metrological analytical
scenario sensitivity envelope across admissible hardware corners.

Fails closed when model architecture (``architecture_known=False``), GPU specs,
or input parameters are missing or physically invalid.
"""
from __future__ import annotations

from dataclasses import dataclass
from itertools import product
import math

from ..domain import EnergyKind, EnergyQuantity
from .cloud_registry import (
    DatacenterGpuSpec,
    ModelArchitectureSpec,
    resolve_datacenter_gpu,
    resolve_model_architecture,
)
from .provenance import ParameterProvenance

__all__ = [
    "RooflineEstimate",
    "RooflineCloudEstimator",
    "estimate_roofline_cloud_energy",
]

# Uncalibrated analytical GPU dynamic power decomposition assumptions
# (explicitly listed in undocumented_parameters / model_assumptions).
_COMP_POWER_WEIGHT = 0.65
_MEM_POWER_WEIGHT = 0.35
_DVFS_GAMMA_NOMINAL = 0.50
_DVFS_GAMMA_CORNERS = (0.35, 1.00)  # high active-clock DVFS vs linear proportional power


@dataclass(frozen=True, slots=True)
class RooflineEstimate:
    """Structured phase-aware & MoE-aware Roofline energy estimate with explicit assumptions."""

    status: str  # ok | unavailable
    reason: str | None
    missing_fields: tuple[str, ...]
    energy: EnergyQuantity | None
    total_energy_j: float | None
    it_energy_j: float | None
    pue: float | None
    pue_overhead_j: float | None
    prefill_energy_j: float | None
    decode_energy_j: float | None
    range_min_j: float | None
    range_max_j: float | None
    # Strictly None for Roofline: scenario envelopes are NOT metrological uncertainties
    uncertainty_semi_width_j: float | None
    prefill_time_s: float | None
    decode_time_s: float | None
    prefill_flops: float | None
    decode_flops: float | None
    decode_bytes_transferred: float | None
    model_id: str
    gpu_id: str | None
    tp: int | None
    batch_size: int
    dtype_bytes: float | None
    is_moe: bool | None
    provenance: tuple[ParameterProvenance, ...] = ()
    scenario_envelope_semi_width_j: float | None = None
    range_semantics: str = "analytical_scenario_sensitivity_envelope_not_statistical_ci"
    is_statistical_confidence_interval: bool = False
    is_metrological_uncertainty: bool = False
    prefill_power_w: float | None = None
    decode_power_w: float | None = None
    prefill_achieved_mfu: float | None = None
    prefill_achieved_mbu: float | None = None
    decode_achieved_mfu: float | None = None
    decode_achieved_mbu: float | None = None
    prefill_bottleneck: str | None = None
    decode_bottleneck: str | None = None
    prefill_bytes_transferred: float | None = None
    decode_weight_bytes: float | None = None
    decode_kv_bytes: float | None = None
    moe_expected_experts_prefill: float | None = None
    moe_expected_experts_decode: float | None = None
    undocumented_parameters: tuple[str, ...] = ()
    model_assumptions: tuple[str, ...] = ()


def _is_valid_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_valid_real(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def _moe_expected_loaded_params(
    arch: ModelArchitectureSpec,
    tokens_in_pass: float,
) -> tuple[float, float]:
    """Expected distinct parameters loaded from HBM across ``tokens_in_pass`` tokens.

    Decomposes total and active parameters into shared parameters (embeddings,
    attention, norms, dense layers, shared experts) plus per-expert parameters:
        P_exp    = (P_tot - P_act) / (E - k)
        P_shared = max(0, P_act - k * P_exp)
    Under uniform independent top-k routing among E routed experts, the expected
    number of distinct routed experts touched by T tokens is:
        E[E_active(T)] = E * (1 - (1 - k / E)^T)
    Exact at boundaries: T=1 -> P_act; T -> inf -> P_tot.
    """
    active_params = arch.active_params_b * 1e9
    total_params = arch.total_params_b * 1e9
    if tokens_in_pass <= 0.0:
        return 0.0, 0.0
    if not arch.is_moe or arch.num_experts <= arch.num_active_experts:
        return active_params, float(arch.num_active_experts)

    e_total = float(arch.num_experts)
    k_active = float(arch.num_active_experts)
    p_expert = max(0.0, (total_params - active_params) / (e_total - k_active))
    p_shared = max(0.0, active_params - k_active * p_expert)

    # Numerically stable computation of 1 - (1 - k/E)^T = -expm1(T * log1p(-k/E))
    frac = k_active / e_total
    if frac >= 1.0:
        expected_experts = e_total
    else:
        expected_experts = e_total * (-math.expm1(tokens_in_pass * math.log1p(-frac)))
    expected_experts = min(e_total, max(k_active if tokens_in_pass >= 1.0 else 0.0, expected_experts))
    loaded = min(total_params, p_shared + expected_experts * p_expert)
    return loaded, expected_experts


def _phase_node_power_w(
    *,
    gpu: DatacenterGpuSpec,
    tp: float,
    achieved_comp_frac: float,
    achieved_mem_frac: float,
    dvfs_gamma: float,
) -> float:
    """Continuous Roofline-coupled node IT power strictly bounded in [P_idle, P_TDP] per GPU."""
    a_comp = min(1.0, max(0.0, achieved_comp_frac))
    a_mem = min(1.0, max(0.0, achieved_mem_frac))
    dynamic_span = gpu.tdp_w - gpu.idle_power_w
    power_util = _COMP_POWER_WEIGHT * (a_comp ** dvfs_gamma) + _MEM_POWER_WEIGHT * (a_mem ** dvfs_gamma)
    power_util = min(1.0, max(0.0, power_util))
    gpu_power_w = gpu.idle_power_w + dynamic_span * power_util
    return tp * (gpu_power_w + gpu.host_overhead_per_gpu_w)


def _estimate_single_corner(
    *,
    arch: ModelArchitectureSpec,
    gpu: DatacenterGpuSpec,
    prompt_tokens: int,
    completion_tokens: int,
    batch_size: int,
    tp: int,
    dtype_bytes: float,
    kv_dtype_bytes: float,
    mfu_prefill: float,
    mbu_decode: float,
    pue: float,
    dvfs_gamma: float,
) -> dict[str, float | str]:
    """Evaluate one physically consistent (MFU, MBU, PUE, DVFS gamma) corner of the Roofline."""
    n_in = float(prompt_tokens)
    n_out = float(completion_tokens)
    b = float(batch_size)
    tp_f = float(tp)

    active_params = arch.active_params_b * 1e9
    effective_peak_tflops = (
        gpu.peak_fp8_tflops
        if (dtype_bytes <= 1.0 and gpu.peak_fp8_tflops is not None)
        else gpu.peak_bf16_tflops
    )
    peak_flops_node = tp_f * effective_peak_tflops * 1e12
    peak_bw_node = tp_f * gpu.hbm_bandwidth_gbs * 1e9
    eff_peak_flops = mfu_prefill * peak_flops_node
    eff_hbm_bw = mbu_decode * peak_bw_node

    kv_per_token_batch_bytes = (
        2.0
        * float(arch.n_layers)
        * float(arch.n_kv_heads)
        * float(arch.head_dim)
        * kv_dtype_bytes
        * b
    )

    # 1. Prefill (causal FlashAttention + dense/MoE active FLOPs; weights + KV writes in HBM)
    if n_in > 0.0:
        prefill_loaded_params, moe_exp_prefill = _moe_expected_loaded_params(arch, n_in * b)
        # Causal self-attention computes lower-triangular n_in * (n_in + 1) / 2 pairs (4 FLOPs/head-dim pair)
        attn_flops_prefill = (
            2.0
            * float(arch.n_layers)
            * float(arch.n_heads)
            * float(arch.head_dim)
            * n_in
            * (n_in + 1.0)
            * b
        )
        prefill_flops = 2.0 * active_params * n_in * b + attn_flops_prefill
        prefill_mem_bytes = prefill_loaded_params * dtype_bytes + kv_per_token_batch_bytes * n_in

        t_prefill_compute = prefill_flops / eff_peak_flops
        t_prefill_mem = prefill_mem_bytes / eff_hbm_bw
        t_prefill = max(t_prefill_compute, t_prefill_mem)
        prefill_bottleneck = "compute" if t_prefill_compute >= t_prefill_mem else "memory_bandwidth"

        prefill_ach_mfu = min(1.0, prefill_flops / (t_prefill * peak_flops_node))
        prefill_ach_mbu = min(1.0, prefill_mem_bytes / (t_prefill * peak_bw_node))
        p_prefill_node = _phase_node_power_w(
            gpu=gpu,
            tp=tp_f,
            achieved_comp_frac=prefill_ach_mfu,
            achieved_mem_frac=prefill_ach_mbu,
            dvfs_gamma=dvfs_gamma,
        )
    else:
        moe_exp_prefill = 0.0
        prefill_flops = 0.0
        prefill_mem_bytes = 0.0
        t_prefill = 0.0
        prefill_bottleneck = "none"
        prefill_ach_mfu = 0.0
        prefill_ach_mbu = 0.0
        p_prefill_node = 0.0

    # 2. Decode (autoregressive steps s = 0..n_out-1: read past n_in+s KV + write 1 new KV + load active weights)
    if n_out > 0.0:
        decode_step_params, moe_exp_decode = _moe_expected_loaded_params(arch, b)
        kv_read_steps = n_out * n_in + 0.5 * n_out * max(0.0, n_out - 1.0)
        kv_write_steps = n_out
        attn_steps_decode = kv_read_steps + kv_write_steps  # sum_{s=0}^{n_out-1} (n_in + s + 1)

        attn_flops_decode = (
            4.0
            * float(arch.n_layers)
            * float(arch.n_heads)
            * float(arch.head_dim)
            * attn_steps_decode
            * b
        )
        decode_flops = 2.0 * active_params * n_out * b + attn_flops_decode
        decode_weight_bytes = n_out * decode_step_params * dtype_bytes
        decode_kv_bytes = kv_per_token_batch_bytes * (kv_read_steps + kv_write_steps)
        decode_mem_bytes = decode_weight_bytes + decode_kv_bytes

        t_decode_compute = decode_flops / eff_peak_flops
        t_decode_mem = decode_mem_bytes / eff_hbm_bw
        t_decode = max(t_decode_compute, t_decode_mem)
        decode_bottleneck = "memory_bandwidth" if t_decode_mem >= t_decode_compute else "compute"

        decode_ach_mfu = min(1.0, decode_flops / (t_decode * peak_flops_node))
        decode_ach_mbu = min(1.0, decode_mem_bytes / (t_decode * peak_bw_node))
        p_decode_node = _phase_node_power_w(
            gpu=gpu,
            tp=tp_f,
            achieved_comp_frac=decode_ach_mfu,
            achieved_mem_frac=decode_ach_mbu,
            dvfs_gamma=dvfs_gamma,
        )
    else:
        moe_exp_decode = 0.0
        decode_flops = 0.0
        decode_weight_bytes = 0.0
        decode_kv_bytes = 0.0
        decode_mem_bytes = 0.0
        t_decode = 0.0
        decode_bottleneck = "none"
        decode_ach_mfu = 0.0
        decode_ach_mbu = 0.0
        p_decode_node = 0.0

    # 3. Energy per request (amortized across batch size b) and strict IT / PUE separation
    e_prefill_it = (p_prefill_node * t_prefill) / b
    e_decode_it = (p_decode_node * t_decode) / b
    e_it = e_prefill_it + e_decode_it
    e_total = e_it * pue
    pue_overhead = e_total - e_it

    return {
        "total_j": e_total,
        "it_j": e_it,
        "prefill_j": e_prefill_it * pue,
        "decode_j": e_decode_it * pue,
        "pue_overhead_j": pue_overhead,
        "t_prefill_s": t_prefill,
        "t_decode_s": t_decode,
        "prefill_flops": prefill_flops,
        "decode_flops": decode_flops,
        "prefill_bytes": prefill_mem_bytes,
        "decode_weight_bytes": decode_weight_bytes,
        "decode_kv_bytes": decode_kv_bytes,
        "decode_bytes": decode_mem_bytes,
        "prefill_power_w": p_prefill_node,
        "decode_power_w": p_decode_node,
        "prefill_ach_mfu": prefill_ach_mfu,
        "prefill_ach_mbu": prefill_ach_mbu,
        "decode_ach_mfu": decode_ach_mfu,
        "decode_ach_mbu": decode_ach_mbu,
        "prefill_bottleneck": prefill_bottleneck,
        "decode_bottleneck": decode_bottleneck,
        "moe_exp_prefill": moe_exp_prefill,
        "moe_exp_decode": moe_exp_decode,
    }


def _unavailable_estimate(
    *,
    reason: str,
    missing_fields: tuple[str, ...],
    model_id: str,
    gpu_id: str | None,
    batch_size: int,
    dtype_bytes: float | None,
    is_moe: bool | None = None,
) -> RooflineEstimate:
    return RooflineEstimate(
        status="unavailable",
        reason=reason,
        missing_fields=missing_fields,
        energy=None,
        total_energy_j=None,
        it_energy_j=None,
        pue=None,
        pue_overhead_j=None,
        prefill_energy_j=None,
        decode_energy_j=None,
        range_min_j=None,
        range_max_j=None,
        uncertainty_semi_width_j=None,
        prefill_time_s=None,
        decode_time_s=None,
        prefill_flops=None,
        decode_flops=None,
        decode_bytes_transferred=None,
        model_id=model_id,
        gpu_id=gpu_id,
        tp=None,
        batch_size=batch_size,
        dtype_bytes=dtype_bytes,
        is_moe=is_moe,
        scenario_envelope_semi_width_j=None,
        undocumented_parameters=missing_fields,
    )


def estimate_roofline_cloud_energy(
    *,
    model_name: str,
    prompt_tokens: int,
    completion_tokens: int,
    gpu_id: str | None = None,
    batch_size: int = 1,
    tp_override: int | None = None,
    dtype_bytes_override: float | None = None,
    kv_dtype_bytes_override: float | None = None,
    pue_override: float | None = None,
    model_spec: ModelArchitectureSpec | None = None,
) -> RooflineEstimate:
    """Evaluate phase-aware, MoE-aware analytical Roofline model with provenance & scenario envelope."""
    if not _is_valid_int(prompt_tokens) or not _is_valid_int(completion_tokens):
        raise ValueError("prompt_tokens and completion_tokens must be integers")
    if prompt_tokens < 0 or completion_tokens < 0:
        raise ValueError("prompt_tokens and completion_tokens must be non-negative")
    if not _is_valid_int(batch_size) or batch_size <= 0:
        raise ValueError("batch_size must be a positive integer")
    if tp_override is not None and (not _is_valid_int(tp_override) or tp_override < 1):
        raise ValueError("tp_override must be a positive integer")
    if dtype_bytes_override is not None:
        if not _is_valid_real(dtype_bytes_override) or float(dtype_bytes_override) <= 0.0 or float(dtype_bytes_override) > 16.0:
            raise ValueError("dtype_bytes_override must be finite and in (0, 16]")
    if kv_dtype_bytes_override is not None:
        if not _is_valid_real(kv_dtype_bytes_override) or float(kv_dtype_bytes_override) <= 0.0 or float(kv_dtype_bytes_override) > 16.0:
            raise ValueError("kv_dtype_bytes_override must be finite and in (0, 16]")
    if pue_override is not None:
        if not _is_valid_real(pue_override) or float(pue_override) < 1.0:
            raise ValueError("pue_override must be finite and >= 1.0")

    if prompt_tokens == 0 and completion_tokens == 0:
        return _unavailable_estimate(
            reason="both_prompt_and_completion_tokens_zero",
            missing_fields=("prompt_tokens", "completion_tokens"),
            model_id=model_name,
            gpu_id=gpu_id,
            batch_size=batch_size,
            dtype_bytes=float(dtype_bytes_override) if dtype_bytes_override is not None else None,
        )

    arch = model_spec
    opaque_reason: str | None = None
    if arch is None:
        arch, opaque_reason = resolve_model_architecture(model_name)

    if arch is None or not arch.architecture_known:
        return _unavailable_estimate(
            reason=opaque_reason or f"architecture_unknown:{model_name}",
            missing_fields=("model_architecture_spec", "active_params_b", "n_layers", "d_model"),
            model_id=model_name,
            gpu_id=gpu_id,
            batch_size=batch_size,
            dtype_bytes=float(dtype_bytes_override) if dtype_bytes_override is not None else None,
        )

    resolved_gpu_id = gpu_id or arch.recommended_gpu_id
    gpu = resolve_datacenter_gpu(resolved_gpu_id)
    if gpu is None:
        return _unavailable_estimate(
            reason=f"unknown_datacenter_gpu:{resolved_gpu_id}",
            missing_fields=("datacenter_gpu_spec",),
            model_id=arch.model_id,
            gpu_id=resolved_gpu_id,
            batch_size=batch_size,
            dtype_bytes=float(dtype_bytes_override) if dtype_bytes_override is not None else None,
            is_moe=arch.is_moe,
        )

    dtype_bytes = float(dtype_bytes_override) if dtype_bytes_override is not None else arch.default_dtype_bytes
    kv_dtype_bytes = float(kv_dtype_bytes_override) if kv_dtype_bytes_override is not None else dtype_bytes

    # Compute minimum TP degree needed to hold weights + 15% runtime activations + peak KV cache in VRAM
    weight_gb = arch.total_params_b * dtype_bytes
    peak_kv_gb = (
        2.0
        * float(arch.n_layers)
        * float(arch.n_kv_heads)
        * float(arch.head_dim)
        * kv_dtype_bytes
        * float(batch_size)
        * float(prompt_tokens + completion_tokens)
    ) / 1e9
    min_tp_for_vram = max(1, int(math.ceil((weight_gb * 1.15 + peak_kv_gb) / gpu.vram_gb)))

    def _is_valid_tp(candidate_tp: int) -> bool:
        if candidate_tp < 1:
            return False
        if arch.n_heads % candidate_tp != 0:
            return False
        if candidate_tp <= arch.n_kv_heads and arch.n_kv_heads % candidate_tp != 0:
            return False
        return True

    def _next_valid_tp(min_tp: int) -> int:
        cand = max(1, int(min_tp))
        while cand <= arch.n_heads:
            if _is_valid_tp(cand):
                return cand
            cand += 1
        # If VRAM requires more GPUs than attention heads, round up to next power-of-2 multiple
        p2 = 1
        while p2 < min_tp:
            p2 *= 2
        return p2

    if tp_override is not None:
        if not _is_valid_tp(int(tp_override)):
            return _unavailable_estimate(
                reason=(
                    f"invalid_tp_override:{tp_override}_incompatible_with_"
                    f"n_heads={arch.n_heads}_n_kv_heads={arch.n_kv_heads}"
                ),
                missing_fields=("valid_tensor_parallel_degree",),
                model_id=arch.model_id,
                gpu_id=gpu.gpu_id,
                batch_size=batch_size,
                dtype_bytes=dtype_bytes,
                is_moe=arch.is_moe,
            )
        tp = _next_valid_tp(max(min_tp_for_vram, int(tp_override)))
    else:
        tp = _next_valid_tp(max(min_tp_for_vram, arch.recommended_tp))

    pue_nom = float(pue_override) if pue_override is not None else gpu.default_pue
    pue_corners = (pue_nom,) if pue_override is not None else (
        min(pue_nom, gpu.pue_range[0]),
        max(pue_nom, gpu.pue_range[1]),
    )

    mfu_lo, mfu_nom, mfu_hi = gpu.mfu_prefill_range
    mbu_lo, mbu_nom, mbu_hi = gpu.mbu_decode_range

    nominal = _estimate_single_corner(
        arch=arch,
        gpu=gpu,
        prompt_tokens=prompt_tokens,
        completion_tokens=completion_tokens,
        batch_size=batch_size,
        tp=tp,
        dtype_bytes=dtype_bytes,
        kv_dtype_bytes=kv_dtype_bytes,
        mfu_prefill=mfu_nom,
        mbu_decode=mbu_nom,
        pue=pue_nom,
        dvfs_gamma=_DVFS_GAMMA_NOMINAL,
    )

    # Evaluate physically admissible corners of (MFU, MBU, PUE, DVFS power coupling) without
    # arbitrary 0.90/1.10 scale factors, capturing inverse time-vs-power correlation faithfully.
    corner_totals: list[float] = [float(nominal["total_j"])]
    for mfu_c, mbu_c, pue_c, gamma_c in product(
        (mfu_lo, mfu_hi),
        (mbu_lo, mbu_hi),
        pue_corners,
        _DVFS_GAMMA_CORNERS,
    ):
        c_res = _estimate_single_corner(
            arch=arch,
            gpu=gpu,
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            batch_size=batch_size,
            tp=tp,
            dtype_bytes=dtype_bytes,
            kv_dtype_bytes=kv_dtype_bytes,
            mfu_prefill=mfu_c,
            mbu_decode=mbu_c,
            pue=pue_c,
            dvfs_gamma=gamma_c,
        )
        corner_totals.append(float(c_res["total_j"]))

    range_min_j = min(corner_totals)
    range_max_j = max(corner_totals)
    envelope_semi_width_j = 0.5 * (range_max_j - range_min_j)

    undocumented: list[str] = [
        "gpu_power_utilization_curve_uncalibrated_analytical_assumption",
        "host_cpu_ram_nic_overhead_estimated_not_measured",
        "provider_actual_batch_size_and_continuous_batching_unobserved",
    ]
    if gpu_id is None:
        undocumented.append("provider_actual_gpu_sku_unverified_using_registry_default")
    if tp_override is None:
        undocumented.append("provider_actual_tp_degree_unverified_using_vram_minimum_or_default")
    elif tp > tp_override:
        undocumented.append("tp_override_raised_to_satisfy_vram_weights_plus_kv_capacity")
    if pue_override is None:
        undocumented.append("provider_actual_pue_unverified_using_industry_envelope")
    if kv_dtype_bytes_override is None:
        undocumented.append("kv_cache_dtype_assumed_equal_to_weight_dtype")
    if tp > 1:
        undocumented.append("tp_interconnect_allreduce_communication_latency_unmodelled")
    if arch.is_moe:
        undocumented.append("moe_routing_skew_and_expert_load_imbalance_unobserved_uniform_assumed")
    if arch.family == "deepseek_v3":
        undocumented.append("mla_compressed_kv_approximated_via_effective_kv_heads")

    assumptions: tuple[str, ...] = (
        f"gpu_dynamic_power_model=idle+(tdp-idle)*({_COMP_POWER_WEIGHT}*a_comp^gamma+{_MEM_POWER_WEIGHT}*a_mem^gamma), gamma_nom={_DVFS_GAMMA_NOMINAL}",
        f"scenario_envelope_corners=mfu[{mfu_lo},{mfu_hi}] x mbu[{mbu_lo},{mbu_hi}] x pue{list(pue_corners)} x dvfs_gamma{list(_DVFS_GAMMA_CORNERS)}",
        "prefill_attention=causal_flashattention_lower_triangular_no_hbm_n2_matrix",
        "decode_kv_traffic=reads(n_in+s)+writes(1)_per_step_s=0..n_out-1",
        "range_min_max_is_deterministic_scenario_sensitivity_envelope_NOT_statistical_ci_or_gum_uncertainty",
    )

    provs: list[ParameterProvenance] = [gpu.provenance]
    if arch.provenance is not None:
        provs.append(arch.provenance)
    provs.append(
        ParameterProvenance(
            parameter_set_id="casualwatt-roofline-phase-moe-v2",
            source_type="first_principles_analytical_model",
            calibration_scope=(
                f"Roofline causal Prefill + Decode HBM/KV-cache + probabilistic MoE routing "
                f"({arch.active_params_b}B active / {arch.total_params_b}B total), GPU={gpu.gpu_id}, TP={tp}, PUE={pue_nom}"
            ),
            hardware_context=f"{tp}x {gpu.name}",
            runtime_context=f"batch_size={batch_size}, dtype_bytes={dtype_bytes}, kv_dtype_bytes={kv_dtype_bytes}",
            notes=tuple(undocumented),
        )
    )

    notes = (
        "modelled analytical Roofline estimate (NOT a physical measurement)",
        "scenario sensitivity envelope [range_min_j, range_max_j] is NOT a statistical confidence interval or GUM uncertainty",
        f"model_id={arch.model_id}",
        f"gpu_id={gpu.gpu_id}",
        f"tp={tp}",
        f"batch_size={batch_size}",
        f"is_moe={arch.is_moe}",
        f"it_energy_j={float(nominal['it_j']):.6f}",
        f"pue={pue_nom:.4f}",
        f"pue_overhead_j={float(nominal['pue_overhead_j']):.6f}",
        f"prefill_energy_j={float(nominal['prefill_j']):.6f}",
        f"decode_energy_j={float(nominal['decode_j']):.6f}",
        f"scenario_range_min_j={range_min_j:.6f}",
        f"scenario_range_max_j={range_max_j:.6f}",
        f"undocumented_parameter_count={len(undocumented)}",
    )

    energy = EnergyQuantity(
        joules=float(nominal["total_j"]),
        kind=EnergyKind.MODELLED,
        method="roofline-phase-moe-analytical",
        domain="cloud_server",
        uncertainty_j=None,
        standard_uncertainty_j=None,
        conservative_bound_j=None,
        coverage_factor_k=None,
        uncertainty_semantics="analytical_scenario_envelope_non_metrological",
        qualified_for_gum=False,
        inputs=(
            "model_architecture_spec",
            "datacenter_gpu_spec",
            "prompt_tokens",
            "completion_tokens",
            "batch_size",
            "pue",
        ),
        notes=notes,
    )

    return RooflineEstimate(
        status="ok",
        reason=None,
        missing_fields=(),
        energy=energy,
        total_energy_j=float(nominal["total_j"]),
        it_energy_j=float(nominal["it_j"]),
        pue=pue_nom,
        pue_overhead_j=float(nominal["pue_overhead_j"]),
        prefill_energy_j=float(nominal["prefill_j"]),
        decode_energy_j=float(nominal["decode_j"]),
        range_min_j=range_min_j,
        range_max_j=range_max_j,
        uncertainty_semi_width_j=None,
        prefill_time_s=float(nominal["t_prefill_s"]),
        decode_time_s=float(nominal["t_decode_s"]),
        prefill_flops=float(nominal["prefill_flops"]),
        decode_flops=float(nominal["decode_flops"]),
        decode_bytes_transferred=float(nominal["decode_bytes"]),
        model_id=arch.model_id,
        gpu_id=gpu.gpu_id,
        tp=tp,
        batch_size=batch_size,
        dtype_bytes=dtype_bytes,
        is_moe=arch.is_moe,
        provenance=tuple(provs),
        scenario_envelope_semi_width_j=envelope_semi_width_j,
        range_semantics="analytical_scenario_sensitivity_envelope_not_statistical_ci",
        is_statistical_confidence_interval=False,
        is_metrological_uncertainty=False,
        prefill_power_w=float(nominal["prefill_power_w"]),
        decode_power_w=float(nominal["decode_power_w"]),
        prefill_achieved_mfu=float(nominal["prefill_ach_mfu"]),
        prefill_achieved_mbu=float(nominal["prefill_ach_mbu"]),
        decode_achieved_mfu=float(nominal["decode_ach_mfu"]),
        decode_achieved_mbu=float(nominal["decode_ach_mbu"]),
        prefill_bottleneck=str(nominal["prefill_bottleneck"]),
        decode_bottleneck=str(nominal["decode_bottleneck"]),
        prefill_bytes_transferred=float(nominal["prefill_bytes"]),
        decode_weight_bytes=float(nominal["decode_weight_bytes"]),
        decode_kv_bytes=float(nominal["decode_kv_bytes"]),
        moe_expected_experts_prefill=float(nominal["moe_exp_prefill"]),
        moe_expected_experts_decode=float(nominal["moe_exp_decode"]),
        undocumented_parameters=tuple(undocumented),
        model_assumptions=assumptions,
    )


class RooflineCloudEstimator:
    """Stateful wrapper around phase-aware & MoE-aware Roofline cloud energy estimation."""

    method = "roofline-phase-moe-analytical"
    domain = "cloud_server"

    def __init__(
        self,
        *,
        default_gpu_id: str | None = None,
        default_pue: float | None = None,
    ) -> None:
        if default_pue is not None and (not _is_valid_real(default_pue) or float(default_pue) < 1.0):
            raise ValueError("default_pue must be finite and >= 1.0")
        self._default_gpu_id = default_gpu_id
        self._default_pue = float(default_pue) if default_pue is not None else None

    def estimate_detailed(
        self,
        *,
        model_name: str,
        prompt_tokens: int,
        completion_tokens: int,
        gpu_id: str | None = None,
        batch_size: int = 1,
        tp_override: int | None = None,
        dtype_bytes_override: float | None = None,
        kv_dtype_bytes_override: float | None = None,
        pue_override: float | None = None,
        model_spec: ModelArchitectureSpec | None = None,
    ) -> RooflineEstimate:
        return estimate_roofline_cloud_energy(
            model_name=model_name,
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            gpu_id=gpu_id or self._default_gpu_id,
            batch_size=batch_size,
            tp_override=tp_override,
            dtype_bytes_override=dtype_bytes_override,
            kv_dtype_bytes_override=kv_dtype_bytes_override,
            pue_override=pue_override if pue_override is not None else self._default_pue,
            model_spec=model_spec,
        )

    def estimate(
        self,
        *,
        model_name: str,
        prompt_tokens: int,
        completion_tokens: int,
        gpu_id: str | None = None,
        batch_size: int = 1,
    ) -> EnergyQuantity | None:
        return self.estimate_detailed(
            model_name=model_name,
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            gpu_id=gpu_id,
            batch_size=batch_size,
        ).energy
