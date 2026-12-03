"""Stateful single-use coordinator for session-matched baseline acquisition."""
from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from time import sleep
from typing import Callable

from .acquisition import AdaptiveBaselineWindowCollector, AdaptiveWindowConfig, WindowAcquisition
from .baseline import BaselineAnalysis, BaselineProtocolConfig, SessionBaselineAnalyzer


class BaselineSessionState(StrEnum):
    NEW = "new"
    PRE_CAPTURED = "pre_captured"
    COMPLETE = "complete"


@dataclass(frozen=True, slots=True)
class BaselineSessionResult:
    session_id: str
    profile_id: str
    pre_acquisition: WindowAcquisition
    post_acquisition: WindowAcquisition | None
    analysis: BaselineAnalysis | None
    protocol_config: BaselineProtocolConfig
    acquisition_config: AdaptiveWindowConfig
    pre_acquisitions: tuple[WindowAcquisition, ...] = ()
    post_acquisitions: tuple[WindowAcquisition, ...] = ()
    blocks_per_phase: int = 3
    max_blocks_per_phase: int = 8


class BaselineSessionWorkflow:
    """Bracket workload execution with pre and optional post baseline blocks."""

    def __init__(
        self,
        *,
        session_id: str,
        profile_id: str,
        method: str,
        domain: str,
        collector: AdaptiveBaselineWindowCollector,
        analyzer: SessionBaselineAnalyzer,
        blocks_per_phase: int = 3,
        max_blocks_per_phase: int = 8,
        capture_post_phase: bool = True,
        cooldown_s: float = 0.0,
        sleeper: Callable[[float], None] = sleep,
    ):
        if not all(x.strip() for x in (session_id, profile_id, method, domain)):
            raise ValueError("session/profile/method/domain identity is required")
        if isinstance(blocks_per_phase, bool) or not isinstance(blocks_per_phase, int) or blocks_per_phase < 1:
            raise ValueError("blocks_per_phase must be a positive integer")
        if (
            isinstance(max_blocks_per_phase, bool)
            or not isinstance(max_blocks_per_phase, int)
            or max_blocks_per_phase < blocks_per_phase
        ):
            raise ValueError("max_blocks_per_phase must be an integer >= blocks_per_phase")
        if cooldown_s < 0:
            raise ValueError("cooldown_s must be non-negative")

        self.session_id = session_id
        self.profile_id = profile_id
        self.method = method
        self.domain = domain
        self._collector = collector
        self._analyzer = analyzer
        self.blocks_per_phase = blocks_per_phase
        self.max_blocks_per_phase = max_blocks_per_phase
        self.capture_post_phase = capture_post_phase
        self.cooldown_s = float(cooldown_s)
        self._sleeper = sleeper
        self._state = BaselineSessionState.NEW
        self._pre: WindowAcquisition | None = None
        self._pre_blocks: tuple[WindowAcquisition, ...] = ()

    @property
    def state(self) -> BaselineSessionState:
        return self._state

    def begin(self) -> WindowAcquisition:
        if self._state is not BaselineSessionState.NEW:
            raise RuntimeError(f"begin() invalid in state {self._state.value}")
        blocks = []
        for index in range(self.max_blocks_per_phase):
            if index >= self.blocks_per_phase and self._analyzer.phase_is_stable(
                tuple(x.window for x in blocks if x.window is not None)
            ):
                break
            captured = self._collector.collect(
                window_id=(
                    f"{self.session_id}:pre"
                    if self.blocks_per_phase == self.max_blocks_per_phase == 1
                    else f"{self.session_id}:pre:{index + 1}"
                )
            )
            blocks.append(captured)
            if captured.acquisition_status == "failed":
                break
        self._pre_blocks = tuple(blocks)
        self._pre = self._pre_blocks[0]
        self._state = BaselineSessionState.PRE_CAPTURED
        return self._pre

    def finish(self) -> BaselineSessionResult:
        if self._state is not BaselineSessionState.PRE_CAPTURED or self._pre is None:
            raise RuntimeError(f"finish() invalid in state {self._state.value}")

        if not self.capture_post_phase:
            pre_windows = tuple(x.window for x in self._pre_blocks)
            analysis = None
            if all(x is not None for x in pre_windows) and all(
                x.acquisition_status != "failed" for x in self._pre_blocks
            ):
                analysis = self._analyzer.analyze_pre_only(
                    pre=pre_windows,  # type: ignore[arg-type]
                    method=self.method,
                    domain=self.domain,
                    session_id=self.session_id,
                    profile_id=self.profile_id,
                )
            self._state = BaselineSessionState.COMPLETE
            return BaselineSessionResult(
                session_id=self.session_id,
                profile_id=self.profile_id,
                pre_acquisition=self._pre,
                post_acquisition=None,
                analysis=analysis,
                protocol_config=self._analyzer.config,
                acquisition_config=self._collector.config,
                pre_acquisitions=self._pre_blocks,
                post_acquisitions=(),
                blocks_per_phase=self.blocks_per_phase,
                max_blocks_per_phase=self.max_blocks_per_phase,
            )

        if self.cooldown_s > 0:
            self._sleeper(self.cooldown_s)

        post_list = []
        for index in range(self.max_blocks_per_phase):
            if index >= self.blocks_per_phase and self._analyzer.phase_is_stable(
                tuple(x.window for x in post_list if x.window is not None)
            ):
                break
            captured = self._collector.collect(
                window_id=(
                    f"{self.session_id}:post"
                    if self.blocks_per_phase == self.max_blocks_per_phase == 1
                    else f"{self.session_id}:post:{index + 1}"
                )
            )
            post_list.append(captured)
            if captured.acquisition_status == "failed":
                break
        post_blocks = tuple(post_list)
        post = post_blocks[0]
        analysis = None
        pre_windows = tuple(x.window for x in self._pre_blocks)
        post_windows = tuple(x.window for x in post_blocks)
        if all(x is not None for x in pre_windows + post_windows):
            if post_windows[0].start_monotonic_s < pre_windows[-1].end_monotonic_s:  # type: ignore[union-attr]
                raise ValueError("post-workload baseline window overlaps pre-window")
            if all(x.acquisition_status != "failed" for x in self._pre_blocks + post_blocks):
                analysis = self._analyzer.analyze_blocks(
                    pre=pre_windows,  # type: ignore[arg-type]
                    post=post_windows,  # type: ignore[arg-type]
                    method=self.method,
                    domain=self.domain,
                    session_id=self.session_id,
                    profile_id=self.profile_id,
                )
        self._state = BaselineSessionState.COMPLETE
        return BaselineSessionResult(
            session_id=self.session_id,
            profile_id=self.profile_id,
            pre_acquisition=self._pre,
            post_acquisition=post,
            analysis=analysis,
            protocol_config=self._analyzer.config,
            acquisition_config=self._collector.config,
            pre_acquisitions=self._pre_blocks,
            post_acquisitions=post_blocks,
            blocks_per_phase=self.blocks_per_phase,
            max_blocks_per_phase=self.max_blocks_per_phase,
        )
