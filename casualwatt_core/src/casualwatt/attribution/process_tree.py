"""Process-tree identity tracking keyed by (pid, create_time) across Windows & Linux.

Pure tree reconstruction and delta logic require zero third-party packages;
``psutil`` is imported lazily only inside ``read_process_table`` and
``read_worker_cpu_times`` so unit tests and minimal deployments run without it.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, Iterable, List, Optional, Sequence, Tuple


@dataclass(frozen=True, slots=True)
class ProcInfo:
    """Process table snapshot row."""

    pid: int
    ppid: int
    name: str
    create_time: float


@dataclass(frozen=True, slots=True)
class WorkerProc:
    """Process identity keyed by (pid, create_time) to defeat PID reuse."""

    pid: int
    create_time: float
    name: str = ""


@dataclass(frozen=True, slots=True)
class WorkerDelta:
    """Edge-to-edge CPU time delta and loss diagnostics."""

    workload_cpu_s: float
    worker_exit_in_window: bool
    born: Tuple[WorkerProc, ...] = ()
    lost: Tuple[WorkerProc, ...] = ()
    reused_pids: Tuple[int, ...] = ()


def _norm(name: str) -> str:
    n = (name or "").strip().lower()
    return n[:-4] if n.endswith(".exe") else n


def build_worker_tree(
    procs: Iterable[ProcInfo],
    root_names: Sequence[str],
    runner_names: Sequence[str] = (),
) -> List[WorkerProc]:
    """Reconstruct root processes by executable name + all recursive descendants."""
    del runner_names  # membership comes from lineage, never from runner name alone
    rows = list(procs)
    roots_norm = {_norm(n) for n in root_names}
    children: Dict[int, List[ProcInfo]] = {}
    roots: List[ProcInfo] = []
    for p in rows:
        children.setdefault(p.ppid, []).append(p)
        if _norm(p.name) in roots_norm:
            roots.append(p)
    tree: Dict[int, WorkerProc] = {}
    stack = list(roots)
    while stack:
        p = stack.pop()
        if p.pid in tree:
            continue
        tree[p.pid] = WorkerProc(p.pid, p.create_time, p.name)
        stack.extend(children.get(p.pid, ()))
    return sorted(tree.values(), key=lambda w: w.pid)


def build_process_tree(
    procs: Iterable[ProcInfo], root: WorkerProc
) -> List[WorkerProc]:
    """Build descendants from one exact ``(pid, create_time)`` root."""
    rows = list(procs)
    root_row = next(
        (
            p
            for p in rows
            if p.pid == root.pid and abs(p.create_time - root.create_time) <= 0.05
        ),
        None,
    )
    if root_row is None:
        return []
    children: Dict[int, List[ProcInfo]] = {}
    for proc in rows:
        children.setdefault(proc.ppid, []).append(proc)
    tree: Dict[int, WorkerProc] = {}
    stack = [root_row]
    while stack:
        proc = stack.pop()
        if proc.pid in tree:
            continue
        tree[proc.pid] = WorkerProc(proc.pid, proc.create_time, proc.name)
        stack.extend(children.get(proc.pid, ()))
    return sorted(tree.values(), key=lambda item: item.pid)


def stray_runners(
    procs: Iterable[ProcInfo],
    tree: Iterable[WorkerProc],
    runner_names: Sequence[str],
) -> List[WorkerProc]:
    """Detect runner processes outside the tracked process tree."""
    runner_norm = {_norm(n) for n in runner_names}
    in_tree = {w.pid for w in tree}
    return [
        WorkerProc(p.pid, p.create_time, p.name)
        for p in procs
        if _norm(p.name) in runner_norm and p.pid not in in_tree
    ]


def read_process_table(process_iter: Optional[object] = None) -> List[ProcInfo]:
    """Capture a snapshot of ``(pid, ppid, name, create_time)`` via psutil (or injected iterator)."""
    psutil_mod = None
    if process_iter is None:
        try:
            import psutil as psutil_mod
            iterator = psutil_mod.process_iter
        except ImportError:
            return []
    else:
        iterator = process_iter
    out: List[ProcInfo] = []
    try:
        for p in iterator(["pid", "ppid", "name", "create_time"]):
            info = getattr(p, "info", None) or {}
            try:
                out.append(
                    ProcInfo(
                        pid=int(info["pid"]),
                        ppid=int(info.get("ppid") or 0),
                        name=str(info.get("name") or ""),
                        create_time=float(info.get("create_time") or 0.0),
                    )
                )
            except (KeyError, TypeError, ValueError):
                continue
    except Exception:
        return out
    return out


def read_worker_cpu_times(
    procs: Iterable[WorkerProc],
    process_factory: Optional[object] = None,
) -> Dict[WorkerProc, float]:
    """Read cumulative user+system CPU seconds verifying ``(pid, create_time)`` identity."""
    if process_factory is None:
        try:
            import psutil
            factory = psutil.Process
        except ImportError:
            return {}
    else:
        factory = process_factory

    out: Dict[WorkerProc, float] = {}
    for wp in procs:
        try:
            pr = factory(wp.pid)
            create_time = float(pr.create_time())
            if wp.create_time and abs(create_time - wp.create_time) > 0.05:
                continue
            t = pr.cpu_times()
            out[wp] = float(t.user + t.system)
        except Exception:
            continue
    return out


def worker_cpu_delta(
    start: Dict[WorkerProc, float],
    end: Dict[WorkerProc, float],
) -> WorkerDelta:
    """Compute CPU delta across two snapshots while flagging lost/reused processes."""
    delta = 0.0
    born: List[WorkerProc] = []
    for wp, end_s in end.items():
        start_s = start.get(wp)
        if start_s is None:
            born.append(wp)
            delta += max(float(end_s), 0.0)
        else:
            delta += max(float(end_s) - float(start_s), 0.0)
    lost = [wp for wp in start if wp not in end]
    reused = tuple(sorted({wp.pid for wp in lost} & {wp.pid for wp in born}))
    return WorkerDelta(
        workload_cpu_s=delta,
        worker_exit_in_window=bool(lost),
        born=tuple(sorted(born, key=lambda w: w.pid)),
        lost=tuple(sorted(lost, key=lambda w: w.pid)),
        reused_pids=reused,
    )
