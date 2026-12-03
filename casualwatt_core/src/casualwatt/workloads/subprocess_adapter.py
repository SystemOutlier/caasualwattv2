"""Generic subprocess workload adapter for external black-box targets (CLI scripts, benchmarks)."""
from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path
import subprocess
from typing import Mapping, Sequence


@dataclass(frozen=True, slots=True)
class SubprocessOutcome:
    command: tuple[str, ...]
    pid: int | None
    returncode: int
    stdout: str
    stderr: str


class SubprocessWorkloadAdapter:
    """Run an arbitrary external command through the WorkloadAdapter port.

    CasualWatt observes this process via its PID without bundling or importing
    the target workload's domain code.
    """

    def __init__(
        self,
        command: Sequence[str],
        *,
        cwd: str | os.PathLike[str] | None = None,
        env: Mapping[str, str] | None = None,
        timeout_s: float | None = None,
    ):
        cmd = tuple(str(arg) for arg in command)
        if not cmd:
            raise ValueError("command must not be empty")
        self._command = cmd
        self._cwd = str(Path(cwd)) if cwd is not None else None
        self._env = dict(env) if env is not None else None
        self._timeout_s = timeout_s
        self._proc: subprocess.Popen[str] | None = None
        self._outcome: SubprocessOutcome | None = None

    @property
    def current_pid(self) -> int | None:
        return self._proc.pid if self._proc is not None else None

    @property
    def outcome(self) -> SubprocessOutcome | None:
        return self._outcome

    def prepare(self) -> None:
        self._proc = None
        self._outcome = None

    def start(self) -> int:
        env = None
        if self._env is not None:
            env = {**os.environ, **self._env}
        self._proc = subprocess.Popen(
            self._command,
            cwd=self._cwd,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )
        return self._proc.pid

    def complete(self) -> SubprocessOutcome:
        if self._proc is None:
            raise RuntimeError("subprocess has not been started")
        stdout, stderr = self._proc.communicate(timeout=self._timeout_s)
        code = int(self._proc.returncode)
        self._outcome = SubprocessOutcome(
            command=self._command,
            pid=self._proc.pid,
            returncode=code,
            stdout=stdout or "",
            stderr=stderr or "",
        )
        if code != 0:
            raise RuntimeError(
                f"external workload exited with code {code}: {(stderr or stdout).strip()[:240]}"
            )
        return self._outcome

    def cleanup(self) -> None:
        if self._proc is not None and self._proc.poll() is None:
            self._proc.terminate()
            try:
                self._proc.wait(timeout=5.0)
            except subprocess.TimeoutExpired:
                self._proc.kill()
                self._proc.wait(timeout=5.0)
