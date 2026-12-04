"""Phase-aware and MoE-aware analytical Roofline cloud energy estimator.

Separates inference into compute-bound Prefill and memory-bandwidth-bound
Decode, accounts for sparse MoE active vs total parameters, dynamic KV-cache
traffic over (n_in, n_out), IT energy vs facility PUE overhead, and derives
analytical min/max uncertainty bounds from hardware MFU/MBU/PUE envelopes.

Fails closed when model architecture (``architecture_known=False``) or GPU
hardware specifications are unavailable. Never guesses hidden weights.
"""
from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Sequence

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


@dataclass(frozen=True, slots=True)
class RooflineEstimate:
    """Structured phase-aware & MoE-aware Roofline energy estimate."""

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


def _estimate_single_envelope(
    *,
    arch: ModelArchitectureSpec,
    gpu: DatacenterGpuSpec,
    prompt_tokens: int,
    completion_tokens: int,
    batch_size: int,
    tp: int,
    dtype_bytes: float,
    mfu_prefill: float,
    mbu_decode: float,
    pue: float,
    power_scale: float,
) -> dict[str, float]:
    """Evaluate one (MFU, MBU, PUE, power_scale) point of the analytical Roofline."""
    n_in = float(prompt_tokens)
    n_out = float(completion_tokens)
    b = float(batch_size)
    tp_f = float(tp)

    active_params = arch.active_params_b * 1e9
    total_params = arch.total_params_b * 1e9

    # MoE: in prefill over sequence length n_in * batch_size tokens, multiple experts are touched
    # bounded above by total_params; per token FLOPs remain 2 * active_params.
    moe_prefill_weight_factor = (
        min(total_params, active_params * max(1.0, min(float(arch.num_experts), n_in * b * 0.25)))
        if arch.is_moe
        else active_params
    )

    kv_per_token_bytes = (
        2.0
        * float(arch.n_layers)
        * float(arch.n_kv_heads)
        * float(arch.head_dim)
        * dtype_bytes
        * b
    )

    # 1. Prefill (compute-intensive for large n_in, weight-bounded for tiny prompts)
    attn_flops_prefill = (
        4.0 * float(arch.n_layers) * float(arch.n_heads) * float(arch.head_dim) * (n_in * n_in) * b
        if n_in > 0
        else 0.0
    )
    prefill_flops = (2.0 * active_params * n_in * b + attn_flops_prefill) if n_in > 0 else 0.0
    prefill_mem_bytes = (
        moe_prefill_weight_factor * dtype_bytes + kv_per_token_bytes * n_in
        if n_in > 0
        else 0.0
    )
    eff_peak_flops = tp_f * mfu_prefill * gpu.peak_bf16_tflops * 1e12
    eff_hbm_bw = tp_f * mbu_decode * gpu.hbm_bandwidth_gbs * 1e9
    t_prefill_compute = prefill_flops / eff_peak_flops if prefill_flops > 0 else 0.0
    t_prefill_mem = prefill_mem_bytes / eff_hbm_bw if prefill_mem_bytes > 0 else 0.0
    t_prefill = max(t_prefill_compute, t_prefill_mem)

    # 2. Decode (memory-bandwidth-bound across autoregressive steps t = 0..n_out-1)
    kv_steps = n_out * n_in + 0.5 * n_out * max(0.0, n_out - 1.0)
    attn_flops_decode = (
        4.0 * float(arch.n_layers) * float(arch.n_heads) * float(arch.head_dim) * kv_steps * b
        if n_out > 0
        else 0.0
    )
    decode_flops = (2.0 * active_params * n_out * b + attn_flops_decode) if n_out > 0 else 0.0

    # At small batch sizes MoE loads routed active weights per step; larger batches saturate experts
    moe_step_params = (
        active_params
        if (not arch.is_moe or b == 1.0)
        else min(total_params, active_params * max(1.0, math.log2(b + 1.0)))
    )
    decode_weight_bytes = n_out * moe_step_params * dtype_bytes
    decode_kv_bytes = kv_per_token_bytes * kv_steps
    decode_mem_bytes = decode_weight_bytes + decode_kv_bytes

    t_decode_compute = decode_flops / eff_peak_flops if decode_flops > 0 else 0.0
    t_decode_mem = decode_mem_bytes / eff_hbm_bw if decode_mem_bytes > 0 else 0.0
    t_decode = max(t_decode_compute, t_decode_mem)

    # 3. Node IT power per phase (GPU dynamic + idle + host CPU/RAM overhead)
    dynamic_span = gpu.tdp_w - gpu.idle_power_w
    # Compute-bound prefill draws high SM + tensor power (~0.75-0.95 of dynamic headroom)
    prefill_gpu_util = 0.85 if t_prefill_compute >= t_prefill_mem else 0.55
    # Bandwidth-bound decode draws HBM + lower SM utilization (~0.45-0.65 of dynamic headroom)
    decode_gpu_util = 0.52 if t_decode_mem >= t_decode_compute else 0.78

    p_prefill_node = tp_f * (
        (gpu.idle_power_w + prefill_gpu_util * dynamic_span + gpu.host_overhead_per_gpu_w) * power_scale
    )
    p_decode_node = tp_f * (
        (gpu.idle_power_w + decode_gpu_util * dynamic_span + gpu.host_overhead_per_gpu_w) * power_scale
    )
    # Clamp node power safely to physical hardware ceiling (TDP + 1.2x host overhead per GPU)
    max_node_w = tp_f * (gpu.tdp_w + gpu.host_overhead_per_gpu_w * 1.25)
    min_node_w = tp_f * (gpu.idle_power_w + gpu.host_overhead_per_gpu_w * 0.5)
    p_prefill_node = min(max_node_w, max(min_node_w, p_prefill_node))
    p_decode_node = min(max_node_w, max(min_node_w, p_decode_node))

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
        "decode_bytes": decode_mem_bytes,
    }


def estimate_roofline_cloud_energy(
    *,
    model_name: str,
    prompt_tokens: int,
    completion_tokens: int,
    gpu_id: str | None = None,
    batch_size: int = 1,
    tp_override: int | None = None,
    dtype_bytes_override: float | None = None,
    pue_override: float | None = None,
    model_spec: ModelArchitectureSpec | None = None,
) -> RooflineEstimate:
    """Evaluate phase-aware, MoE-aware analytical Roofline model with provenance & range bounds."""
    if int(prompt_tokens) < 0 or int(completion_tokens) < 0:
        raise ValueError("prompt_tokens and completion_tokens must be non-negative")
    if int(batch_size) <= 0:
        raise ValueError("batch_size must be positive")
    if int(prompt_tokens) == 0 and int(completion_tokens) == 0:
        return RooflineEstimate(
            status="unavailable",
            reason="both_prompt_and_completion_tokens_zero",
            missing_fields=("prompt_tokens", "completion_tokens"),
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
            model_id=model_name,
            gpu_id=gpu_id,
            tp=None,
            batch_size=int(batch_size),
            dtype_bytes=dtype_bytes_override,
            is_moe=None,
        )

    arch = model_spec
    opaque_reason: str | None = None
    if arch is None:
        arch, opaque_reason = resolve_model_architecture(model_name)

    if arch is None or not arch.architecture_known:
        return RooflineEstimate(
            status="unavailable",
            reason=opaque_reason or f"architecture_unknown:{model_name}",
            missing_fields=("model_architecture_spec", "active_params_b", "n_layers", "d_model"),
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
            model_id=model_name,
            gpu_id=gpu_id,
            tp=None,
            batch_size=int(batch_size),
            dtype_bytes=dtype_bytes_override,
            is_moe=None,
        )

    resolved_gpu_id = gpu_id or arch.recommended_gpu_id
    gpu = resolve_datacenter_gpu(resolved_gpu_id)
    if gpu is None:
        return RooflineEstimate(
            status="unavailable",
            reason=f"unknown_datacenter_gpu:{resolved_gpu_id}",
            missing_fields=("datacenter_gpu_spec",),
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
            model_id=arch.model_id,
            gpu_id=resolved_gpu_id,
            tp=None,
            batch_size=int(batch_size),
            dtype_bytes=dtype_bytes_override,
            is_moe=arch.is_moe,
        )

    dtype_bytes = float(dtype_bytes_override) if dtype_bytes_override is not None else arch.default_dtype_bytes
    if not math.isfinite(dtype_bytes) or dtype_bytes <= 0.0:
        raise ValueError("dtype_bytes_override must be positive and finite")

    # Compute minimum TP degree needed to hold total weights in GPU VRAM
    weight_gb = arch.total_params_b * dtype_bytes
    min_tp_for_vram = max(1, int(math.ceil((weight_gb * 1.15) / gpu.vram_gb)))
    tp = max(min_tp_for_vram, int(tp_override) if tp_override is not None else arch.recommended_tp)

    pue_nom = float(pue_override) if pue_override is not None else gpu.default_pue
    if not math.isfinite(pue_nom) or pue_nom < 1.0:
        raise ValueError("pue_override must be >= 1.0")
    pue_lo = min(pue_nom, gpu.pue_range[0]) if pue_override is None else pue_nom
    pue_hi = max(pue_nom, gpu.pue_range[1]) if pue_override is None else pue_nom

    mfu_lo, mfu_nom, mfu_hi = gpu.mfu_prefill_range
    mbu_lo, mbu_nom, mbu_hi = gpu.mbu_decode_range

    nominal = _estimate_single_envelope(
        arch=arch,
        gpu=gpu,
        prompt_tokens=int(prompt_tokens),
        completion_tokens=int(completion_tokens),
        batch_size=int(batch_size),
        tp=tp,
        dtype_bytes=dtype_bytes,
        mfu_prefill=mfu_nom,
        mbu_decode=mbu_nom,
        pue=pue_nom,
        power_scale=1.0,
    )
    optimistic = _estimate_single_envelope(
        arch=arch,
        gpu=gpu,
        prompt_tokens=int(prompt_tokens),
        completion_tokens=int(completion_tokens),
        batch_size=int(batch_size),
        tp=tp,
        dtype_bytes=dtype_bytes,
        mfu_prefill=mfu_hi,
        mbu_decode=mbu_hi,
        pue=pue_lo,
        power_scale=0.90,
    )
    conservative = _estimate_single_envelope(
        arch=arch,
        gpu=gpu,
        prompt_tokens=int(prompt_tokens),
        completion_tokens=int(completion_tokens),
        batch_size=int(batch_size),
        tp=tp,
        dtype_bytes=dtype_bytes,
        mfu_prefill=mfu_lo,
        mbu_decode=mbu_lo,
        pue=pue_hi,
        power_scale=1.10,
    )

    range_min_j = min(optimistic["total_j"], nominal["total_j"], conservative["total_j"])
    range_max_j = max(optimistic["total_j"], nominal["total_j"], conservative["total_j"])
    semi_width_j = 0.5 * (range_max_j - range_min_j)

    provs: list[ParameterProvenance] = [gpu.provenance]
    if arch.provenance is not None:
        provs.append(arch.provenance)
    provs.append(
        ParameterProvenance(
            parameter_set_id="casualwatt-roofline-phase-moe-v1",
            source_type="first_principles_analytical_model",
            calibration_scope=(
                f"Prefill compute/memory + Decode HBM/KV-cache Roofline, MoE active/total aware "
                f"({arch.active_params_b}B active / {arch.total_params_b}B total), GPU={gpu.gpu_id}, TP={tp}, PUE={pue_nom}"
            ),
            hardware_context=f"{tp}x {gpu.name}",
            runtime_context=f"batch_size={batch_size}, dtype_bytes={dtype_bytes}",
        )
    )

    notes = (
        "modelled analytical Roofline estimate (NOT a physical measurement)",
        f"model_id={arch.model_id}",
        f"gpu_id={gpu.gpu_id}",
        f"tp={tp}",
        f"batch_size={batch_size}",
        f"is_moe={arch.is_moe}",
        f"it_energy_j={nominal['it_j']:.6f}",
        f"pue={pue_nom:.4f}",
        f"pue_overhead_j={nominal['pue_overhead_j']:.6f}",
        f"prefill_energy_j={nominal['prefill_j']:.6f}",
        f"decode_energy_j={nominal['decode_j']:.6f}",
        f"range_min_j={range_min_j:.6f}",
        f"range_max_j={range_max_j:.6f}",
    )

    energy = EnergyQuantity(
        joules=nominal["total_j"],
        kind=EnergyKind.MODELLED,
        method="roofline-phase-moe-analytical",
        domain="cloud_server",
        uncertainty_j=semi_width_j,
        conservative_bound_j=semi_width_j,
        uncertainty_semantics="modelled_range_interval_semi_width",
        qualified_for_gum=False,
        inputs=("model_architecture_spec", "datacenter_gpu_spec", "prompt_tokens", "completion_tokens", "batch_size", "pue"),
        notes=notes,
    )

    return RooflineEstimate(
        status="ok",
        reason=None,
        missing_fields=(),
        energy=energy,
        total_energy_j=nominal["total_j"],
        it_energy_j=nominal["it_j"],
        pue=pue_nom,
        pue_overhead_j=nominal["pue_overhead_j"],
        prefill_energy_j=nominal["prefill_j"],
        decode_energy_j=nominal["decode_j"],
        range_min_j=range_min_j,
        range_max_j=range_max_j,
        uncertainty_semi_width_j=semi_width_j,
        prefill_time_s=nominal["t_prefill_s"],
        decode_time_s=nominal["t_decode_s"],
        prefill_flops=nominal["prefill_flops"],
        decode_flops=nominal["decode_flops"],
        decode_bytes_transferred=nominal["decode_bytes"],
        model_id=arch.model_id,
        gpu_id=gpu.gpu_id,
        tp=tp,
        batch_size=int(batch_size),
        dtype_bytes=dtype_bytes,
        is_moe=arch.is_moe,
        provenance=tuple(provs),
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
        self._default_gpu_id = default_gpu_id
        self._default_pue = default_pue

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
