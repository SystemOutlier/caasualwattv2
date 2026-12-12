"""Verified datacenter GPU, open-weight LLM architecture, and calibrated lookup registries.

Every numerical specification carries explicit primary-source provenance (official
hardware datasheets or published HuggingFace ``config.json`` / model cards).
Proprietary closed-weight models MUST have ``architecture_known=False`` so
analytical Roofline estimators fail closed rather than guessing parameter counts.
"""
from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Mapping

from .provenance import ParameterProvenance

__all__ = [
    "CAL_EMPIRICAL_LOOKUP_REGISTRY",
    "DATACENTER_GPU_REGISTRY",
    "DatacenterGpuSpec",
    "EmpiricalCloudLookupEntry",
    "MODEL_ARCHITECTURE_REGISTRY",
    "ModelArchitectureSpec",
    "PROPRIETARY_OPAQUE_MODELS",
    "lookup_empirical_cloud_entry",
    "resolve_datacenter_gpu",
    "resolve_model_architecture",
]


@dataclass(frozen=True, slots=True)
class DatacenterGpuSpec:
    """Verified datacenter accelerator hardware envelope for analytical energy modelling."""

    gpu_id: str
    vendor: str
    name: str
    tdp_w: float
    idle_power_w: float
    host_overhead_per_gpu_w: float
    peak_bf16_tflops: float
    hbm_bandwidth_gbs: float
    vram_gb: float
    mfu_prefill_range: tuple[float, float, float]  # (low_conservative, nominal, high_optimistic)
    mbu_decode_range: tuple[float, float, float]  # (low_conservative, nominal, high_optimistic)
    default_pue: float
    pue_range: tuple[float, float]
    provenance: ParameterProvenance
    peak_fp8_tflops: float | None = None

    def __post_init__(self) -> None:
        if not self.gpu_id.strip():
            raise ValueError("gpu_id is required")
        if self.tdp_w <= 0.0 or self.idle_power_w < 0.0 or self.idle_power_w > self.tdp_w:
            raise ValueError("invalid GPU power bounds")
        if self.peak_bf16_tflops <= 0.0 or self.hbm_bandwidth_gbs <= 0.0 or self.vram_gb <= 0.0:
            raise ValueError("peak_bf16_tflops, hbm_bandwidth_gbs, and vram_gb must be positive")
        if self.peak_fp8_tflops is not None and (not math.isfinite(self.peak_fp8_tflops) or self.peak_fp8_tflops <= 0.0):
            raise ValueError("peak_fp8_tflops must be finite and positive when provided")
        for rng in (self.mfu_prefill_range, self.mbu_decode_range):
            lo, nom, hi = rng
            if not (0.0 < lo <= nom <= hi <= 1.0):
                raise ValueError(f"utilization range must satisfy 0 < lo <= nom <= hi <= 1, got {rng}")
        if not (1.0 <= self.pue_range[0] <= self.default_pue <= self.pue_range[1]):
            raise ValueError("pue_range must bracket default_pue >= 1.0")


@dataclass(frozen=True, slots=True)
class ModelArchitectureSpec:
    """Verified open-weight decoder-only Transformer / MoE architecture specification."""

    model_id: str
    aliases: tuple[str, ...]
    family: str
    architecture_known: bool
    is_moe: bool
    total_params_b: float
    active_params_b: float
    n_layers: int
    d_model: int
    n_heads: int
    n_kv_heads: int
    head_dim: int
    ffn_hidden_dim: int
    num_experts: int = 1
    num_active_experts: int = 1
    default_dtype_bytes: float = 2.0  # BF16/FP16 default unless quantized
    recommended_gpu_id: str = "H100_SXM"
    recommended_tp: int = 1
    provenance: ParameterProvenance | None = None

    def __post_init__(self) -> None:
        if not self.model_id.strip():
            raise ValueError("model_id is required")
        if self.architecture_known:
            if self.total_params_b <= 0.0 or self.active_params_b <= 0.0:
                raise ValueError("total_params_b and active_params_b must be positive")
            if self.active_params_b > self.total_params_b + 1e-9:
                raise ValueError("active_params_b cannot exceed total_params_b")
            if self.n_layers <= 0 or self.d_model <= 0 or self.n_heads <= 0 or self.n_kv_heads <= 0:
                raise ValueError("layer/attention dimensions must be positive")
            if self.n_kv_heads > self.n_heads:
                raise ValueError("n_kv_heads cannot exceed n_heads")
            if self.head_dim <= 0 or self.ffn_hidden_dim <= 0:
                raise ValueError("head_dim and ffn_hidden_dim must be positive")
            if self.num_experts < 1 or not (1 <= self.num_active_experts <= self.num_experts):
                raise ValueError("invalid expert counts")
            if not math.isfinite(self.default_dtype_bytes) or self.default_dtype_bytes <= 0.0:
                raise ValueError("default_dtype_bytes must be positive")
            if self.recommended_tp < 1:
                raise ValueError("recommended_tp must be >= 1")


@dataclass(frozen=True, slots=True)
class EmpiricalCloudLookupEntry:
    """Verified calibrated empirical lookup point (Tier 1) with strict comparability metadata."""

    entry_id: str
    provider: str
    model_id: str
    gpu_id: str
    quantization: str
    it_energy_per_output_token_j: float
    it_energy_per_prompt_token_j: float
    pue: float
    range_rel_half_width: float
    batch_policy: str
    provenance: ParameterProvenance

    def __post_init__(self) -> None:
        if not self.entry_id.strip() or not self.model_id.strip():
            raise ValueError("entry_id and model_id are required")
        if self.it_energy_per_output_token_j <= 0.0 or self.it_energy_per_prompt_token_j < 0.0:
            raise ValueError("token energy coefficients must be positive/non-negative")
        if self.pue < 1.0 or not (0.0 <= self.range_rel_half_width < 1.0):
            raise ValueError("invalid pue or uncertainty half-width")


DATACENTER_GPU_REGISTRY: dict[str, DatacenterGpuSpec] = {
    "H100_SXM": DatacenterGpuSpec(
        gpu_id="H100_SXM",
        vendor="NVIDIA",
        name="NVIDIA H100 SXM5 80GB",
        tdp_w=700.0,
        idle_power_w=135.0,
        host_overhead_per_gpu_w=120.0,
        peak_bf16_tflops=989.0,  # Dense FP16/BF16 Tensor Core without sparsity
        hbm_bandwidth_gbs=3350.0,
        vram_gb=80.0,
        mfu_prefill_range=(0.35, 0.55, 0.72),
        mbu_decode_range=(0.45, 0.65, 0.80),
        default_pue=1.20,
        pue_range=(1.10, 1.35),
        provenance=ParameterProvenance(
            parameter_set_id="nvidia-h100-sxm5-datasheet-2023",
            source_type="hardware_datasheet",
            calibration_scope="Single-GPU SXM5 700W TDP, HBM3 3.35 TB/s, dense BF16 989 TFLOP/s, dense FP8 1979 TFLOP/s",
            hardware_context="NVIDIA HGX H100 SXM5 80GB",
            citation="NVIDIA H100 Tensor Core GPU Architecture Whitepaper & Datasheet (2023)",
            notes=("Dense BF16/FP8 ratings (without 2:4 sparsity).", "Conservative hyperscale PUE envelope [1.10, 1.35]."),
        ),
        peak_fp8_tflops=1979.0,  # Dense FP8 Tensor Core without sparsity
    ),
    "H200_SXM": DatacenterGpuSpec(
        gpu_id="H200_SXM",
        vendor="NVIDIA",
        name="NVIDIA H200 SXM 141GB",
        tdp_w=700.0,
        idle_power_w=140.0,
        host_overhead_per_gpu_w=120.0,
        peak_bf16_tflops=989.0,
        hbm_bandwidth_gbs=4800.0,
        vram_gb=141.0,
        mfu_prefill_range=(0.35, 0.55, 0.72),
        mbu_decode_range=(0.45, 0.65, 0.80),
        default_pue=1.20,
        pue_range=(1.10, 1.35),
        provenance=ParameterProvenance(
            parameter_set_id="nvidia-h200-sxm-datasheet-2024",
            source_type="hardware_datasheet",
            calibration_scope="Single-GPU SXM 700W TDP, HBM3e 4.8 TB/s, dense BF16 989 TFLOP/s, dense FP8 1979 TFLOP/s",
            hardware_context="NVIDIA HGX H200 SXM 141GB",
            citation="NVIDIA H200 Tensor Core GPU Datasheet (2024)",
        ),
        peak_fp8_tflops=1979.0,  # Dense FP8 Tensor Core without sparsity
    ),
    "A100_80GB_SXM": DatacenterGpuSpec(
        gpu_id="A100_80GB_SXM",
        vendor="NVIDIA",
        name="NVIDIA A100 SXM4 80GB",
        tdp_w=400.0,
        idle_power_w=75.0,
        host_overhead_per_gpu_w=100.0,
        peak_bf16_tflops=312.0,
        hbm_bandwidth_gbs=2039.0,
        vram_gb=80.0,
        mfu_prefill_range=(0.35, 0.52, 0.70),
        mbu_decode_range=(0.45, 0.62, 0.78),
        default_pue=1.20,
        pue_range=(1.10, 1.35),
        provenance=ParameterProvenance(
            parameter_set_id="nvidia-a100-sxm4-80gb-datasheet-2021",
            source_type="hardware_datasheet",
            calibration_scope="Single-GPU SXM4 400W TDP, HBM2e 2039 GB/s, dense BF16 312 TFLOP/s (no native FP8)",
            hardware_context="NVIDIA HGX A100 80GB SXM4",
            citation="NVIDIA A100 Tensor Core GPU Datasheet (2021)",
        ),
        peak_fp8_tflops=None,
    ),
    "L40S": DatacenterGpuSpec(
        gpu_id="L40S",
        vendor="NVIDIA",
        name="NVIDIA L40S 48GB PCIe",
        tdp_w=350.0,
        idle_power_w=60.0,
        host_overhead_per_gpu_w=90.0,
        peak_bf16_tflops=362.0,
        hbm_bandwidth_gbs=864.0,
        vram_gb=48.0,
        mfu_prefill_range=(0.32, 0.50, 0.68),
        mbu_decode_range=(0.42, 0.60, 0.76),
        default_pue=1.20,
        pue_range=(1.10, 1.35),
        provenance=ParameterProvenance(
            parameter_set_id="nvidia-l40s-datasheet-2023",
            source_type="hardware_datasheet",
            calibration_scope="Single-GPU PCIe 350W TDP, GDDR6 864 GB/s, dense BF16 362 TFLOP/s, dense FP8 733 TFLOP/s",
            hardware_context="NVIDIA L40S 48GB PCIe",
            citation="NVIDIA L40S GPU Datasheet (2023)",
        ),
        peak_fp8_tflops=733.0,  # Dense FP8 Tensor Core without sparsity
    ),
}


MODEL_ARCHITECTURE_REGISTRY: dict[str, ModelArchitectureSpec] = {
    "meta-llama/Llama-3.3-70B-Instruct": ModelArchitectureSpec(
        model_id="meta-llama/Llama-3.3-70B-Instruct",
        aliases=(
            "llama-3.3-70b-instruct",
            "llama-3.3-70b",
            "llama3.3:70b",
            "meta-llama/llama-3.3-70b-instruct",
            "meta-llama/llama-3.3-70b-instruct:free",
            "llama-3.3-70b-versatile",
            "llama-3.1-70b-instruct",
            "llama-3.1-70b",
        ),
        family="llama3",
        architecture_known=True,
        is_moe=False,
        total_params_b=70.6,
        active_params_b=70.6,
        n_layers=80,
        d_model=8192,
        n_heads=64,
        n_kv_heads=8,
        head_dim=128,
        ffn_hidden_dim=28672,
        num_experts=1,
        num_active_experts=1,
        default_dtype_bytes=2.0,
        recommended_gpu_id="H100_SXM",
        recommended_tp=2,
        provenance=ParameterProvenance(
            parameter_set_id="hf-llama-3.3-70b-instruct-config",
            source_type="published_model_config",
            calibration_scope="Official HuggingFace config.json architecture specification",
            hardware_context="Recommended serving baseline: 2x H100 SXM5 80GB (BF16, TP=2)",
            citation="Meta AI (2024), Llama 3.3 70B Instruct config.json",
        ),
    ),
    "meta-llama/Llama-3.1-8B-Instruct": ModelArchitectureSpec(
        model_id="meta-llama/Llama-3.1-8B-Instruct",
        aliases=(
            "llama-3.1-8b-instruct",
            "llama-3.1-8b",
            "llama-3.1-8b-instant",
            "llama3.1:8b",
            "llama3:8b",
            "meta-llama/llama-3.1-8b-instruct",
            "meta-llama/llama-3.1-8b-instruct:free",
        ),
        family="llama3",
        architecture_known=True,
        is_moe=False,
        total_params_b=8.03,
        active_params_b=8.03,
        n_layers=32,
        d_model=4096,
        n_heads=32,
        n_kv_heads=8,
        head_dim=128,
        ffn_hidden_dim=14336,
        num_experts=1,
        num_active_experts=1,
        default_dtype_bytes=2.0,
        recommended_gpu_id="H100_SXM",
        recommended_tp=1,
        provenance=ParameterProvenance(
            parameter_set_id="hf-llama-3.1-8b-instruct-config",
            source_type="published_model_config",
            calibration_scope="Official HuggingFace config.json architecture specification",
            hardware_context="Recommended serving baseline: 1x H100 SXM5 80GB (BF16, TP=1)",
            citation="Meta AI (2024), Llama 3.1 8B Instruct config.json",
        ),
    ),
    "Qwen/Qwen2.5-7B-Instruct": ModelArchitectureSpec(
        model_id="Qwen/Qwen2.5-7B-Instruct",
        aliases=(
            "qwen2.5-7b-instruct",
            "qwen2.5:7b",
            "qwen2.5-7b",
            "qwen/qwen2.5-7b-instruct",
            "qwen/qwen2.5-7b-instruct:free",
            "qwen/qwen-2.5-7b-instruct",
            "qwen/qwen-2.5-7b-instruct:free",
        ),
        family="qwen2.5",
        architecture_known=True,
        is_moe=False,
        total_params_b=7.62,
        active_params_b=7.62,
        n_layers=28,
        d_model=3584,
        n_heads=28,
        n_kv_heads=4,
        head_dim=128,
        ffn_hidden_dim=18944,
        num_experts=1,
        num_active_experts=1,
        default_dtype_bytes=2.0,
        recommended_gpu_id="H100_SXM",
        recommended_tp=1,
        provenance=ParameterProvenance(
            parameter_set_id="hf-qwen2.5-7b-instruct-config",
            source_type="published_model_config",
            calibration_scope="Official HuggingFace config.json architecture specification",
            hardware_context="Recommended serving baseline: 1x H100 SXM5 80GB (BF16, TP=1)",
            citation="Qwen Team (2024), Qwen2.5-7B-Instruct config.json",
        ),
    ),
    "mistralai/Mixtral-8x7B-Instruct-v0.1": ModelArchitectureSpec(
        model_id="mistralai/Mixtral-8x7B-Instruct-v0.1",
        aliases=(
            "mixtral-8x7b-instruct-v0.1",
            "mixtral-8x7b",
            "mixtral:8x7b",
            "mixtral-8x7b-32768",
            "open-mixtral-8x7b",
            "mistralai/mixtral-8x7b-instruct-v0.1",
            "mistralai/mixtral-8x7b-instruct",
            "mistralai/mixtral-8x7b-instruct:free",
        ),
        family="mixtral",
        architecture_known=True,
        is_moe=True,
        total_params_b=46.7,
        active_params_b=12.9,
        n_layers=32,
        d_model=4096,
        n_heads=32,
        n_kv_heads=8,
        head_dim=128,
        ffn_hidden_dim=14336,
        num_experts=8,
        num_active_experts=2,
        default_dtype_bytes=2.0,
        recommended_gpu_id="H100_SXM",
        recommended_tp=2,
        provenance=ParameterProvenance(
            parameter_set_id="hf-mixtral-8x7b-instruct-config",
            source_type="published_model_config",
            calibration_scope="Official HuggingFace config.json Sparse MoE architecture specification (8 experts, top-2)",
            hardware_context="Recommended serving baseline: 2x H100 SXM5 80GB (BF16, TP=2)",
            citation="Jiang et al. (2024), Mixtral of Experts, arXiv:2401.04088",
        ),
    ),
    "deepseek-ai/DeepSeek-V3": ModelArchitectureSpec(
        model_id="deepseek-ai/DeepSeek-V3",
        aliases=(
            "deepseek-v3",
            "deepseek-chat",
            "deepseek-ai/deepseek-v3",
            "deepseek/deepseek-chat",
            "deepseek/deepseek-chat:free",
            "deepseek/deepseek-chat-v3-0324",
            "deepseek/deepseek-chat-v3-0324:free",
            "deepseek/deepseek-v3",
        ),
        family="deepseek_v3",
        architecture_known=True,
        is_moe=True,
        total_params_b=671.0,
        active_params_b=37.0,
        n_layers=61,
        d_model=7168,
        n_heads=128,
        n_kv_heads=16,  # Effective compressed KV footprint conservative bound
        head_dim=128,
        ffn_hidden_dim=2048,
        num_experts=256,
        num_active_experts=8,
        default_dtype_bytes=1.0,  # Trained & served natively in FP8
        recommended_gpu_id="H100_SXM",
        recommended_tp=8,
        provenance=ParameterProvenance(
            parameter_set_id="deepseek-v3-technical-report-2024",
            source_type="published_model_config",
            calibration_scope="DeepSeek-V3 Technical Report (671B total / 37B active MoE, FP8)",
            hardware_context="Recommended serving baseline: 8x H100 SXM5 80GB (FP8, TP=8)",
            citation="DeepSeek-AI (2024), DeepSeek-V3 Technical Report, arXiv:2412.19437",
        ),
    ),
    "CohereLabs/c4ai-command-a-03-2025": ModelArchitectureSpec(
        model_id="CohereLabs/c4ai-command-a-03-2025",
        aliases=(
            "command-a-03-2025",
            "c4ai-command-a-03-2025",
            "coherelabs/c4ai-command-a-03-2025",
            "cohere/command-a",
        ),
        family="cohere2",
        architecture_known=True,
        is_moe=False,
        total_params_b=111.0,
        active_params_b=111.0,
        n_layers=64,
        d_model=12288,
        n_heads=96,
        n_kv_heads=8,
        head_dim=128,
        ffn_hidden_dim=36864,
        num_experts=1,
        num_active_experts=1,
        default_dtype_bytes=2.0,
        recommended_gpu_id="H100_SXM",
        recommended_tp=4,
        provenance=ParameterProvenance(
            parameter_set_id="hf-cohere-command-a-03-2025-config",
            source_type="published_model_config",
            calibration_scope="Official HuggingFace CohereLabs/c4ai-command-a-03-2025 config.json (111B dense)",
            hardware_context="Recommended serving baseline: 4x H100 SXM5 80GB (BF16, TP=4)",
            citation="Cohere Labs (2025), c4ai-command-a-03-2025 model card & config.json",
        ),
    ),
    "CohereLabs/c4ai-command-r7b-12-2024": ModelArchitectureSpec(
        model_id="CohereLabs/c4ai-command-r7b-12-2024",
        aliases=(
            "command-r7b-12-2024",
            "c4ai-command-r7b-12-2024",
            "coherelabs/c4ai-command-r7b-12-2024",
            "cohere/command-r7b-12-2024",
        ),
        family="cohere2",
        architecture_known=True,
        is_moe=False,
        total_params_b=8.03,
        active_params_b=8.03,
        n_layers=32,
        d_model=4096,
        n_heads=32,
        n_kv_heads=8,
        head_dim=128,
        ffn_hidden_dim=14336,
        num_experts=1,
        num_active_experts=1,
        default_dtype_bytes=2.0,
        recommended_gpu_id="H100_SXM",
        recommended_tp=1,
        provenance=ParameterProvenance(
            parameter_set_id="hf-cohere-command-r7b-12-2024-config",
            source_type="published_model_config",
            calibration_scope="Official HuggingFace CohereLabs/c4ai-command-r7b-12-2024 config.json (8B dense)",
            hardware_context="Recommended serving baseline: 1x H100 SXM5 80GB (BF16, TP=1)",
            citation="Cohere Labs (2024), c4ai-command-r7b-12-2024 model card & config.json",
        ),
    ),
    "nvidia/NVIDIA-Nemotron-3-Super-120B-A12B": ModelArchitectureSpec(
        model_id="nvidia/NVIDIA-Nemotron-3-Super-120B-A12B",
        aliases=(
            "nvidia/nemotron-3.5-super-vl-120b-a12b",
            "nvidia/nemotron-3.5-super-vl:free",
            "nvidia/nemotron-3-super-120b-a12b",
            "nvidia/nvidia-nemotron-3-super-120b-a12b",
            "nemotron-3.5-super-vl-120b-a12b",
            "nemotron-3-super-120b-a12b",
        ),
        family="nemotron_h_moe",
        architecture_known=True,
        is_moe=True,
        total_params_b=120.6,
        active_params_b=12.7,
        n_layers=88,
        d_model=4096,
        n_heads=32,
        n_kv_heads=2,
        head_dim=128,
        ffn_hidden_dim=1024,
        num_experts=512,
        num_active_experts=22,
        default_dtype_bytes=1.0,  # Native FP8 serving envelope on Hopper/Blackwell
        recommended_gpu_id="H100_SXM",
        recommended_tp=2,
        provenance=ParameterProvenance(
            parameter_set_id="nvidia-nemotron-3-super-120b-a12b-config",
            source_type="published_model_config",
            calibration_scope="NVIDIA Nemotron-3/3.5 Super 120B-A12B hybrid Mamba-2 + Attention + LatentMoE (120.6B total / 12.7B active, FP8)",
            hardware_context="Recommended serving baseline: 2x H100 SXM5 80GB (FP8, TP=2)",
            citation="NVIDIA (2025/2026), Nemotron-3 Super 120B-A12B Technical Specification & config.json",
        ),
    ),
    "nvidia/NVIDIA-Nemotron-3-Nano-30B-A3B": ModelArchitectureSpec(
        model_id="nvidia/NVIDIA-Nemotron-3-Nano-30B-A3B",
        aliases=(
            "nvidia/nemotron-3.5-lightning-30b-a3b",
            "nvidia/nemotron-3-nano-30b-a3b",
            "nvidia/nvidia-nemotron-3-nano-30b-a3b",
            "nemotron-3.5-lightning-30b-a3b",
            "nemotron-3-nano-30b-a3b",
        ),
        family="nemotron_h_moe",
        architecture_known=True,
        is_moe=True,
        total_params_b=31.6,
        active_params_b=3.5,
        n_layers=52,
        d_model=2688,
        n_heads=32,
        n_kv_heads=2,
        head_dim=128,
        ffn_hidden_dim=1856,
        num_experts=128,
        num_active_experts=6,
        default_dtype_bytes=1.0,  # Native FP8 serving envelope
        recommended_gpu_id="H100_SXM",
        recommended_tp=1,
        provenance=ParameterProvenance(
            parameter_set_id="nvidia-nemotron-3-nano-30b-a3b-config",
            source_type="published_model_config",
            calibration_scope="NVIDIA Nemotron-3/3.5 30B-A3B hybrid Mamba-2 + Attention + MoE (31.6B total / 3.5B active, FP8)",
            hardware_context="Recommended serving baseline: 1x H100 SXM5 80GB (FP8, TP=1)",
            citation="NVIDIA (2025/2026), Nemotron-3 Nano / Lightning 30B-A3B Technical Specification & config.json",
        ),
    ),
}

# Explicit catalog of closed-weight / proprietary models whose weights and serving
# hardware are NOT disclosed. Registered so orchestrator refuses proxy guessing.
PROPRIETARY_OPAQUE_MODELS: dict[str, str] = {
    "gpt-4o": "openai_proprietary_undisclosed_architecture",
    "gpt-4o-mini": "openai_proprietary_undisclosed_architecture",
    "openai/gpt-4o-mini": "openai_proprietary_undisclosed_architecture",
    "claude-3-5-haiku-20241022": "anthropic_proprietary_undisclosed_architecture",
    "anthropic/claude-3-5-haiku-20241022": "anthropic_proprietary_undisclosed_architecture",
    "claude-sonnet-4-20250514": "anthropic_proprietary_undisclosed_architecture",
    "gemini-4-hydrogen": "google_proprietary_undisclosed_architecture",
    "gemini-3.1-flash-lite": "google_proprietary_undisclosed_architecture",
    "mistral-small-latest": "mistral_proprietary_undisclosed_architecture",
    "mistral-large-latest": "mistral_proprietary_undisclosed_architecture",
    "seedance-1.0-lite": "bytedance_video_proprietary_undisclosed_architecture",
    "kling-1.6": "kling_video_proprietary_undisclosed_architecture",
    "gen-4-turbo": "runway_video_proprietary_undisclosed_architecture",
}

# Verified empirical lookup registry starts empty of unverified external datasets.
# Callers / laboratory experiments can supply verified calibrated entries explicitly.
CAL_EMPIRICAL_LOOKUP_REGISTRY: dict[tuple[str, str, str], EmpiricalCloudLookupEntry] = {}

_MODEL_ALIAS_INDEX: dict[str, ModelArchitectureSpec] = {}
for _spec in MODEL_ARCHITECTURE_REGISTRY.values():
    _MODEL_ALIAS_INDEX[_spec.model_id.lower()] = _spec
    for _alias in _spec.aliases:
        _MODEL_ALIAS_INDEX[_alias.lower()] = _spec


def resolve_datacenter_gpu(gpu_id: str | None) -> DatacenterGpuSpec | None:
    if not gpu_id:
        return None
    cleaned = gpu_id.strip()
    if cleaned in DATACENTER_GPU_REGISTRY:
        return DATACENTER_GPU_REGISTRY[cleaned]
    lower = cleaned.lower()
    for key, spec in DATACENTER_GPU_REGISTRY.items():
        if key.lower() == lower:
            return spec
    return None


def resolve_model_architecture(model_name: str) -> tuple[ModelArchitectureSpec | None, str | None]:
    """Resolve open-weight model spec or return (None, opaque_reason) fail-closed."""
    cleaned = (model_name or "").strip().lower()
    if not cleaned:
        return None, "empty_model_name"
    if cleaned in _MODEL_ALIAS_INDEX:
        return _MODEL_ALIAS_INDEX[cleaned], None
    if cleaned in PROPRIETARY_OPAQUE_MODELS:
        return None, PROPRIETARY_OPAQUE_MODELS[cleaned]
    # Check delimiter-bounded suffix only (e.g. "huggingface/meta-llama/Llama-3.3-70B-Instruct")
    for alias, spec in _MODEL_ALIAS_INDEX.items():
        if cleaned.endswith("/" + alias) or cleaned.endswith(":" + alias):
            return spec, None
    return None, f"unregistered_or_opaque_architecture:{model_name}"


def lookup_empirical_cloud_entry(
    *,
    provider: str,
    model_name: str,
    gpu_id: str | None = None,
    quantization: str | None = None,
    batch_policy: str | None = None,
    calibration_scope: str | None = None,
    custom_entries: Mapping[tuple[str, str, str], EmpiricalCloudLookupEntry] | None = None,
) -> EmpiricalCloudLookupEntry | None:
    """Look up a verified calibrated empirical entry matching provider/model/gpu and optional scope constraints."""
    pool = custom_entries if custom_entries is not None else CAL_EMPIRICAL_LOOKUP_REGISTRY
    if not pool:
        return None
    norm_prov = (provider or "").strip().lower()
    norm_model = (model_name or "").strip().lower()
    norm_gpu = (gpu_id or "").strip().lower()
    norm_quant = (quantization or "").strip().lower()
    norm_batch = (batch_policy or "").strip().lower()
    norm_scope = (calibration_scope or "").strip().lower()
    for (p, m, g), entry in pool.items():
        if p.lower() != norm_prov or m.lower() != norm_model:
            continue
        if norm_gpu and g.lower() != norm_gpu and g != "*":
            continue
        if norm_quant and entry.quantization.strip().lower() != norm_quant:
            continue
        if norm_batch and entry.batch_policy.strip().lower() != norm_batch:
            continue
        if norm_scope and entry.provenance.calibration_scope.strip().lower() != norm_scope:
            continue
        return entry
    return None
