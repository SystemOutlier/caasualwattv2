#!/usr/bin/env python3
"""Cross-platform launcher for llama-server (Windows, Linux, macOS).

Automatically locates:
1. The `llama-server` / `llama-server.exe` binary (PATH, env var, WinGet, Homebrew, common folders).
2. The main `.gguf` checkpoint directly from an installed Ollama model (picking the largest
   `FROM` blob so multimodal models like `qwen3.5:4b` skip their smaller `mmproj` file),
   or from an explicit `--gguf` path.

Usage:
    python scripts/start_llama_server.py
    python scripts/start_llama_server.py --model qwen3.5:4b --port 8081
    python scripts/start_llama_server.py --gguf path/to/model.gguf --ngl 99
"""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import platform
import re
import shutil
import signal
import subprocess
import sys


def _is_windows() -> bool:
    return platform.system().lower().startswith("win")


def find_llama_server(explicit_bin: str | None = None) -> Path | None:
    """Locate llama-server executable across Windows, Linux, and macOS."""
    candidates_raw: list[str] = []
    if explicit_bin:
        candidates_raw.append(explicit_bin)
    env_bin = os.environ.get("LLAMA_SERVER_BIN")
    if env_bin:
        candidates_raw.append(env_bin)

    for raw in candidates_raw:
        p = Path(raw).expanduser()
        if p.is_file():
            return p.resolve()

    exe_names = ["llama-server.exe", "llama-server"] if _is_windows() else ["llama-server"]
    for name in exe_names:
        found = shutil.which(name)
        if found:
            return Path(found).resolve()

    # Common install directories
    home = Path.home()
    search_roots: list[Path] = [
        Path.cwd(),
        Path.cwd() / "llama.cpp",
        home / "llama.cpp",
        home / "Desktop",
        home / "Downloads",
        home / "Documents",
        home / "bin",
        home / ".local" / "bin",
    ]
    if _is_windows():
        local_app = os.environ.get("LOCALAPPDATA") or str(home / "AppData" / "Local")
        prog_files = os.environ.get("ProgramFiles") or "C:/Program Files"
        prog_data = os.environ.get("ProgramData") or "C:/ProgramData"
        search_roots.insert(0, Path(local_app) / "Microsoft" / "WinGet" / "Links")
        search_roots.insert(1, Path(local_app) / "Microsoft" / "WinGet" / "Packages")
        search_roots.append(Path(local_app) / "Programs")
        search_roots.append(home / "scoop" / "shims")
        search_roots.append(home / "scoop" / "apps" / "llama.cpp")
        search_roots.append(Path(prog_files) / "llama.cpp")
        search_roots.append(Path(prog_data) / "chocolatey" / "bin")
        search_roots.extend([Path("C:/llama.cpp"), Path("C:/tools")])
    else:
        search_roots.extend([Path("/usr/local/bin"), Path("/opt/homebrew/bin"), Path("/opt/llama.cpp")])

    # Quick direct checks first, then bounded recursive scan (depth <= 4)
    target_name = "llama-server.exe" if _is_windows() else "llama-server"
    target_lower = target_name.lower()
    for root in search_roots:
        if not root.exists():
            continue
        direct = root / target_name
        if direct.is_file():
            return direct.resolve()
        direct_bin = root / "build" / "bin" / target_name
        if direct_bin.is_file():
            return direct_bin.resolve()

    for root in search_roots:
        if not root.exists() or not root.is_dir():
            continue
        root_depth = len(root.parts)
        for dirpath, dirnames, filenames in os.walk(root):
            cur = Path(dirpath)
            # Prune deep trees and irrelevant folders for speed
            if len(cur.parts) - root_depth >= 4:
                dirnames[:] = []
            else:
                dirnames[:] = [
                    d for d in dirnames
                    if d.lower() not in {"node_modules", ".git", ".venv", "venv", "__pycache__", "appdata", "dist"}
                ]
            for fn in filenames:
                if fn.lower() == target_lower:
                    return (cur / fn).resolve()

    return None


def resolve_gguf_from_ollama(model_name: str) -> Path | None:
    """Resolve the main GGUF blob path from Ollama, choosing the largest FROM file."""
    ollama_bin = shutil.which("ollama.exe" if _is_windows() else "ollama") or shutil.which("ollama")
    if not ollama_bin and _is_windows():
        local_app = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        cand = Path(local_app) / "Programs" / "Ollama" / "ollama.exe"
        if cand.is_file():
            ollama_bin = str(cand)
    if not ollama_bin:
        return None
    try:
        cp = subprocess.run(
            [ollama_bin, "show", model_name, "--modelfile"],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
    except Exception:
        return None
    if cp.returncode != 0 or not cp.stdout:
        return None

    blobs: list[Path] = []
    for line in cp.stdout.splitlines():
        m = re.match(r"^\s*FROM\s+(.+?)\s*$", line, flags=re.IGNORECASE)
        if not m:
            continue
        raw_path = m.group(1).strip().strip('"').strip("'")
        p = Path(raw_path).expanduser()
        if p.is_file():
            blobs.append(p)

    if not blobs:
        return None
    # Multimodal models (e.g. qwen3.5:4b) list both the main LLM GGUF and a smaller mmproj blob.
    blobs.sort(key=lambda p: p.stat().st_size, reverse=True)
    return blobs[0].resolve()


def binary_supports_flag(llama_bin: Path, flag: str) -> bool:
    """Best-effort check whether the installed llama-server build recognizes a CLI flag."""
    try:
        cp = subprocess.run(
            [str(llama_bin), "--help"],
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
        combined = f"{cp.stdout or ''}\n{cp.stderr or ''}"
        return flag in combined
    except Exception:
        return False


def build_command(
    llama_bin: Path,
    gguf_path: Path,
    alias: str,
    host: str,
    port: int,
    ctx_size: int,
    ngl: int,
    reasoning_budget: int | None,
    threads: int | None,
    extra_args: list[str],
) -> list[str]:
    cmd: list[str] = [
        str(llama_bin),
        "-m", str(gguf_path),
        "--alias", alias,
        "--host", host,
        "--port", str(port),
        "--ctx-size", str(ctx_size),
        "--jinja",
        "-ngl", str(ngl),
    ]
    if threads is not None and threads > 0:
        cmd.extend(["-t", str(threads)])
    if reasoning_budget is not None and binary_supports_flag(llama_bin, "--reasoning-budget"):
        cmd.extend(["--reasoning-budget", str(reasoning_budget)])
    if extra_args:
        cmd.extend(extra_args)
    return cmd


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Cross-platform launcher for llama-server (Windows/Linux/macOS)."
    )
    parser.add_argument(
        "--model",
        default="qwen3.5:4b",
        help="Ollama model name used to auto-locate the GGUF and set --alias (default: qwen3.5:4b).",
    )
    parser.add_argument(
        "--gguf",
        default="",
        help="Explicit path to a .gguf file (overrides Ollama auto-detection).",
    )
    parser.add_argument(
        "--llama-bin",
        default="",
        help="Explicit path to llama-server / llama-server.exe (or set LLAMA_SERVER_BIN).",
    )
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1).")
    parser.add_argument("--port", type=int, default=8081, help="Bind port (default: 8081).")
    parser.add_argument("--ctx-size", type=int, default=8192, help="Context window (default: 8192).")
    parser.add_argument(
        "--ngl",
        type=int,
        default=0,
        help="GPU layers to offload (default: 0 = CPU-only for Intel RAPL/Windows EMI metrology).",
    )
    parser.add_argument("--threads", type=int, default=0, help="Optional CPU thread count (0 = auto).")
    parser.add_argument(
        "--reasoning-budget",
        type=int,
        default=0,
        help="Reasoning token budget passed if supported by llama-server (default: 0; -1 to disable flag).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Print the resolved command without starting llama-server.",
    )
    args, extra_args = parser.parse_known_args()

    llama_bin = find_llama_server(args.llama_bin or None)
    if not llama_bin:
        print("[ERRORE] Impossibile trovare 'llama-server' su questa macchina.", file=sys.stderr)
        if _is_windows():
            print("  Installalo con:  winget install ggml.llamacpp", file=sys.stderr)
            print("  Oppure scarica la release Windows da: https://github.com/ggml-org/llama.cpp/releases", file=sys.stderr)
            print("  Poi riprova o passa:  --llama-bin C:\\percorso\\llama-server.exe", file=sys.stderr)
        elif platform.system().lower() == "darwin":
            print("  Installalo con:  brew install llama.cpp", file=sys.stderr)
        else:
            print("  Compila o scarica llama.cpp da: https://github.com/ggml-org/llama.cpp/releases", file=sys.stderr)
            print("  Poi passa:  --llama-bin /percorso/llama-server", file=sys.stderr)
        return 1

    if args.gguf:
        gguf_path = Path(args.gguf).expanduser().resolve()
        if not gguf_path.is_file():
            print(f"[ERRORE] File GGUF non trovato: {gguf_path}", file=sys.stderr)
            return 1
    else:
        gguf_path = resolve_gguf_from_ollama(args.model)
        if not gguf_path:
            print(f"[ERRORE] Impossibile trovare il file .gguf per '{args.model}' tramite Ollama.", file=sys.stderr)
            print(f"  Assicurati che il modello esista (`ollama pull {args.model}`)", file=sys.stderr)
            print("  oppure specifica un file locale con:  --gguf /percorso/modello.gguf", file=sys.stderr)
            return 1

    rb = None if args.reasoning_budget < 0 else args.reasoning_budget
    cmd = build_command(
        llama_bin=llama_bin,
        gguf_path=gguf_path,
        alias=args.model,
        host=args.host,
        port=args.port,
        ctx_size=args.ctx_size,
        ngl=args.ngl,
        reasoning_budget=rb,
        threads=args.threads if args.threads > 0 else None,
        extra_args=extra_args,
    )

    size_gb = gguf_path.stat().st_size / (1024 ** 3)
    print(f"[llama-server] Binario : {llama_bin}")
    print(f"[llama-server] Modello : {args.model} ({size_gb:.2f} GB) -> {gguf_path}")
    print(f"[llama-server] Endpoint: http://{args.host}:{args.port} (health: http://{args.host}:{args.port}/health)")
    print(f"[llama-server] Comando : {' '.join(cmd)}")

    if args.dry_run:
        return 0

    try:
        proc = subprocess.Popen(cmd)

        def _forward_terminate(_signum: int, _frame: object) -> None:
            try:
                proc.terminate()
            except Exception:
                pass

        try:
            signal.signal(signal.SIGTERM, _forward_terminate)
        except Exception:
            pass

        return proc.wait()
    except KeyboardInterrupt:
        print("\n[llama-server] Arresto richiesto (Ctrl+C)...")
        try:
            proc.terminate()
            proc.wait(timeout=5)
        except Exception:
            pass
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
