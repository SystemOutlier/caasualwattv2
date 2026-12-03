"""Baseline protocol, adaptive acquisition, quiescence checks, and fail-closed gating."""
from .acquisition import (
    AdaptiveBaselineWindowCollector,
    AdaptiveWindowConfig,
    ContinuousPowerRecorder,
    CumulativeCounterPowerSampler,
    WindowAcquisition,
)
from .baseline import (
    BaselineAnalysis,
    BaselineProtocolConfig,
    BaselineWindow,
    PowerObservation,
    SessionBaselineAnalyzer,
)
from .diagnostics import (
    BaselineStatistics,
    ExtendedBaselineAnalyzer,
    ExtendedBaselineResult,
    iqr_filter,
)
from .gating import (
    MetrologicalGateConfig,
    evaluate_quality_gate,
    propagate_incremental_uncertainty_j,
)
from .quiescence import (
    EnvironmentQuiescenceProbe,
    ExecutionEnvironmentMode,
    QuiescenceReport,
)
from .session import (
    BaselineSessionResult,
    BaselineSessionState,
    BaselineSessionWorkflow,
)

__all__ = [
    "AdaptiveBaselineWindowCollector",
    "AdaptiveWindowConfig",
    "BaselineAnalysis",
    "BaselineProtocolConfig",
    "BaselineSessionResult",
    "BaselineSessionState",
    "BaselineSessionWorkflow",
    "BaselineStatistics",
    "BaselineWindow",
    "ContinuousPowerRecorder",
    "CumulativeCounterPowerSampler",
    "EnvironmentQuiescenceProbe",
    "ExecutionEnvironmentMode",
    "ExtendedBaselineAnalyzer",
    "ExtendedBaselineResult",
    "MetrologicalGateConfig",
    "PowerObservation",
    "QuiescenceReport",
    "SessionBaselineAnalyzer",
    "WindowAcquisition",
    "evaluate_quality_gate",
    "iqr_filter",
    "propagate_incremental_uncertainty_j",
]
