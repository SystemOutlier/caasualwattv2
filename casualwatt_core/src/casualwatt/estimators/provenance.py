"""Scientific provenance, license audit, and patent/IP compliance metadata.

Every independent re-implementation in ``casualwatt.estimators`` separates:
1. The abstract scientific/mathematical method published in peer-reviewed
   or preprint literature;
2. The provenance of any empirical or calibrated parameters;
3. The license, dataset-rights, and patent audit status of the source work.

No third-party source code is copied and no third-party benchmark datasets are
redistributed in this package.
"""
from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum

__all__ = [
    "LicenseAuditStatus",
    "ParameterProvenance",
    "PublicationReference",
    "SCIENTIFIC_METHOD_REGISTRY",
    "SWEETSPOT_METHOD_RECORD",
    "ML_ENERGY_METHOD_RECORD",
    "ScientificMethodRecord",
    "TOKENPOWERBENCH_METHOD_RECORD",
    "get_scientific_method_record",
]


class LicenseAuditStatus(StrEnum):
    """Verified licensing status distinguishing papers, code, and datasets."""

    CC_BY_4_0 = "cc-by-4.0"
    APACHE_2_0_WITH_PATENT_GRANT = "apache-2.0-with-patent-grant"
    ARXIV_NONEXCLUSIVE_PAPER_ONLY = "arxiv-nonexclusive-distrib-1.0"
    UNLICENSED_DO_NOT_COPY_OR_REDISTRIBUTE = "unlicensed-do-not-copy-or-redistribute"


@dataclass(frozen=True, slots=True)
class PublicationReference:
    """Bibliographic identity of the primary scientific source."""

    title: str
    authors: tuple[str, ...]
    year: int
    venue_or_archive: str
    arxiv_id: str | None = None
    doi: str | None = None
    url: str | None = None

    def __post_init__(self) -> None:
        if not self.title.strip() or not self.authors:
            raise ValueError("title and at least one author are required")
        if self.year < 2000:
            raise ValueError("year must be valid")


@dataclass(frozen=True, slots=True)
class ParameterProvenance:
    """Explicit origin and validity envelope of numerical model parameters."""

    parameter_set_id: str
    source_type: str  # e.g. 'first_principles', 'user_calibrated', 'runtime_telemetry'
    calibration_scope: str
    hardware_context: str = "unspecified"
    runtime_context: str = "unspecified"
    citation: str | None = None
    notes: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        if not self.parameter_set_id.strip() or not self.source_type.strip():
            raise ValueError("parameter_set_id and source_type are required")
        if not self.calibration_scope.strip():
            raise ValueError("calibration_scope is required")


@dataclass(frozen=True, slots=True)
class ScientificMethodRecord:
    """Immutable audit record separating scientific theory from software code."""

    method_id: str
    method_name: str
    publication: PublicationReference
    paper_license: LicenseAuditStatus
    code_repo_license: LicenseAuditStatus
    dataset_license: LicenseAuditStatus
    patent_and_ip_notes: str
    implementation_cleanliness: str
    assumptions: tuple[str, ...]
    limitations: tuple[str, ...]

    def __post_init__(self) -> None:
        for attr in (
            "method_id",
            "method_name",
            "patent_and_ip_notes",
            "implementation_cleanliness",
        ):
            if not getattr(self, attr).strip():
                raise ValueError(f"{attr} is required")


SWEETSPOT_METHOD_RECORD = ScientificMethodRecord(
    method_id="sweetspot_2026",
    method_name="SweetSpot Analytical Prefill/Decode Polynomial Energy Model",
    publication=PublicationReference(
        title="SweetSpot: An Analytical Model for Predicting Energy Efficiency of LLM Inference",
        authors=(
            "Hiari Pizzini Cavagna",
            "Andrea Proia",
            "Giacomo Madella",
            "Giovanni B. Esposito",
            "Francesco Antici",
            "Daniele Cesarini",
            "Zeynep Kiziltan",
            "Andrea Bartolini",
        ),
        year=2026,
        venue_or_archive="arXiv preprint arXiv:2602.05695v2",
        arxiv_id="2602.05695v2",
        doi="10.48550/arXiv.2602.05695",
        url="https://arxiv.org/abs/2602.05695",
    ),
    paper_license=LicenseAuditStatus.CC_BY_4_0,
    code_repo_license=LicenseAuditStatus.CC_BY_4_0,
    dataset_license=LicenseAuditStatus.CC_BY_4_0,
    patent_and_ip_notes=(
        "Published under CC BY 4.0 (paper and companion Zenodo dataset 10.5281/zenodo.18714476). "
        "No patent claims disclosed in publication. Implementation in CasualWatt derives "
        "equations directly from Sec. 4.1-4.3 and solves NLLS calibration independently in pure Python; "
        "no third-party source code or Zenodo CSV dataset rows are bundled."
    ),
    implementation_cleanliness="independent_from_published_equations_zero_copied_code_zero_dataset_redistribution",
    assumptions=(
        "Standard decoder-only Transformer layer FLOPs and memory traffic scaling in (n_in, n_out).",
        "Polynomial coefficients theta_0..theta_5 are specific to one hardware, runtime, quantization, batch policy, and model.",
        "Closed-form n_out* requires theta_4 > 0 and non-negative numerator (concave/U-shaped E_tok regime).",
    ),
    limitations=(
        "Published MAPE (~1.79%) applies to 1B-9B dense models on single H100 TensorRT-LLM (max_batch=1024, TP=1, PP=1).",
        "Cannot be transferred without recalibration across GPUs, providers, TP/PP topologies, MoE routing, or batching regimes.",
        "Reported telemetry is GPU-domain unless separate host/facility telemetry is measured.",
    ),
)


ML_ENERGY_METHOD_RECORD = ScientificMethodRecord(
    method_id="ml_energy_2025",
    method_name="ML.ENERGY Service-Aware Steady-State Energy Accounting & Pareto Optimization",
    publication=PublicationReference(
        title="The ML.ENERGY Benchmark: Toward Automated Inference Energy Measurement and Optimization",
        authors=(
            "Jae-Won Chung",
            "Jeff J. Ma",
            "Ruofan Wu",
            "Jiachen Liu",
            "Oh Jun Kweon",
            "Yuxuan Xia",
            "Zhiyu Wu",
            "Mosharaf Chowdhury",
        ),
        year=2025,
        venue_or_archive="arXiv preprint arXiv:2505.06371v2",
        arxiv_id="2505.06371v2",
        doi="10.48550/arXiv.2505.06371",
        url="https://arxiv.org/abs/2505.06371",
    ),
    paper_license=LicenseAuditStatus.ARXIV_NONEXCLUSIVE_PAPER_ONLY,
    code_repo_license=LicenseAuditStatus.APACHE_2_0_WITH_PATENT_GRANT,
    dataset_license=LicenseAuditStatus.ARXIV_NONEXCLUSIVE_PAPER_ONLY,
    patent_and_ip_notes=(
        "Reference repository ml-energy/benchmark carries Apache License 2.0 (includes express patent grant); "
        "publication carries arXiv perpetual non-exclusive license. "
        "CasualWatt independently re-implements Equations (1)-(2) and Sec. 3.2-3.4 algorithms without copying code "
        "or redistributing leaderboard datasets."
    ),
    implementation_cleanliness="independent_from_published_equations_zero_copied_code_zero_dataset_redistribution",
    assumptions=(
        "Continuous/iteration-level batching LLM servers exhibit a batch-saturated steady state at max configured batch size.",
        "Steady-state average energy per output token is representative of amortized multi-request production service.",
        "Latency constraint metric matches application SLA: TPOT for streaming chat vs full completion time for batch/coding/diffusion.",
    ),
    limitations=(
        "If queue never saturates at configured_max_batch_size, steady-state attribution returns None rather than fabricated numbers.",
        "Token-proportional attribution inside steady state averages prefill heterogeneity across queued requests.",
    ),
)


TOKENPOWERBENCH_METHOD_RECORD = ScientificMethodRecord(
    method_id="tokenpowerbench_2025",
    method_name="TokenPowerBench Multi-Level Spatial & Phase-Aligned Temporal LLM Energy Accounting",
    publication=PublicationReference(
        title="TokenPowerBench: Benchmarking the Power Consumption of LLM Inference",
        authors=(
            "Chenxu Niu",
            "Wei Zhang",
            "Jie Li",
            "Yongjian Zhao",
            "Tongyang Wang",
            "Xi Wang",
            "Yong Chen",
        ),
        year=2025,
        venue_or_archive="arXiv preprint arXiv:2512.03024v1 (AAAI '26)",
        arxiv_id="2512.03024v1",
        doi="10.48550/arXiv.2512.03024",
        url="https://arxiv.org/abs/2512.03024",
    ),
    paper_license=LicenseAuditStatus.ARXIV_NONEXCLUSIVE_PAPER_ONLY,
    code_repo_license=LicenseAuditStatus.UNLICENSED_DO_NOT_COPY_OR_REDISTRIBUTE,
    dataset_license=LicenseAuditStatus.UNLICENSED_DO_NOT_COPY_OR_REDISTRIBUTE,
    patent_and_ip_notes=(
        "GitHub repository chenxuniu/TokenPowerBench reports NO open-source license file (license=None) via GitHub API. "
        "No patent filings identified in the AAAI '26 / arXiv publication. "
        "Per strict IP hygiene, zero code or data files from that repository were read, copied, or redistributed; "
        "this module is an independent clean-room mathematical implementation solely of Sections 3-4 of arXiv:2512.03024v1."
    ),
    implementation_cleanliness="clean_room_math_only_from_arxiv_paper_zero_repo_inspection_or_dataset_copying",
    assumptions=(
        "All power telemetry streams share aligned monotonic timestamps.",
        "Prefill interval [t_prefill_start, t_first_token] and decode interval [t_first_token, t_decode_end] partition inference cleanly.",
        "Spatial components (GPU, CPU, DRAM, residual Others) are measured on non-overlapping boundaries.",
    ),
    limitations=(
        "Under concurrent continuous batching on shared GPUs, single-request phase boundaries overlap across requests.",
        "Requires physical/telemetry power traces (NVML/DCGM, RAPL, IPMI/PDU); unavailable on opaque remote cloud APIs.",
    ),
)


SCIENTIFIC_METHOD_REGISTRY: dict[str, ScientificMethodRecord] = {
    SWEETSPOT_METHOD_RECORD.method_id: SWEETSPOT_METHOD_RECORD,
    ML_ENERGY_METHOD_RECORD.method_id: ML_ENERGY_METHOD_RECORD,
    TOKENPOWERBENCH_METHOD_RECORD.method_id: TOKENPOWERBENCH_METHOD_RECORD,
}


def get_scientific_method_record(method_id: str) -> ScientificMethodRecord:
    """Return immutable scientific provenance & license audit record."""
    if method_id not in SCIENTIFIC_METHOD_REGISTRY:
        raise KeyError(f"Unknown scientific method id: {method_id!r}")
    return SCIENTIFIC_METHOD_REGISTRY[method_id]
