from __future__ import annotations

from pathlib import Path
import sys
import unittest

_SCRIPTS_DIR = Path(__file__).resolve().parent.parent / "scripts"
if str(_SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPTS_DIR))

from casualwatt.domain import EnergyKind, EnergyReading  # noqa: E402
from casualwatt.ports import EnergySource  # noqa: E402
from casualwatt.workloads.ollama import OllamaBackend  # noqa: E402
import run_phase2_lifecycle_study as p2  # noqa: E402


class _MockCounterSource(EnergySource):
    method = "linux_rapl"
    domain = "cpu_package"
    available = True
    energy_kind = EnergyKind.MEASURED

    def __init__(self) -> None:
        self._t = 0.0
        self._j = 100.0
        self._step_power_w = 20.0

    def set_power(self, watts: float) -> None:
        self._step_power_w = watts

    def advance(self, dt_s: float, watts: float | None = None) -> None:
        p = self._step_power_w if watts is None else watts
        self._t += dt_s
        self._j += p * dt_s

    def read(self) -> EnergyReading:
        self._t += 0.25
        self._j += 20.0 * 0.25
        return EnergyReading(
            value_j=self._j,
            monotonic_s=self._t,
            counter_id="mock-rapl-0",
            method=self.method,
            domain=self.domain,
            uncertainty_j=0.05,
        )


class _MockResp:
    def __init__(self, data: dict):
        self._data = data

    def raise_for_status(self) -> None:
        return None

    def json(self) -> dict:
        return self._data


class TestPhase2LifecycleStudy(unittest.TestCase):
    def test_alias_resolution(self) -> None:
        installed = [
            "hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest",
            "llama3.2:3b",
            "llama3.1:8b",
            "llama3.2:3b-instruct-q4_K_M",
        ]
        resolved = p2.resolve_model_tags(
            ["Qwen3-0.6B-Q6_K", "llama3.2:3b", "llama3.1:8b", "llama3.2:3b-instruct-q4_K_M"],
            installed,
        )
        self.assertEqual(resolved, installed)

    def test_five_phase_and_amortization_burst_conserved(self) -> None:
        source = _MockCounterSource()
        call_idx = {"n": 0}

        def _poster(url: str, json: dict, timeout: float):  # noqa: ARG001
            call_idx["n"] += 1
            if json.get("keep_alive") == 0:
                source.advance(0.4, 24.0)
                return _MockResp({"done": True})
            if json.get("prompt") == "Hi":
                source.advance(1.2, 45.0)
                return _MockResp({"response": "Hi", "load_duration": int(1.1e9), "prompt_eval_count": 2, "eval_count": 1})
            if json.get("prompt") == "Reply with OK.":
                source.advance(0.6, 35.0)
                return _MockResp({"response": "OK", "load_duration": 0, "prompt_eval_count": 4, "eval_count": 2})
            source.advance(1.0, 50.0)
            return _MockResp({
                "response": '{"active_mean_power_w": 35.37, "peak_kv_cache_mb": 320}',
                "load_duration": 0,
                "prompt_eval_duration": int(0.3e9),
                "eval_duration": int(0.7e9),
                "prompt_eval_count": 260,
                "eval_count": 40,
            })

        ollama = OllamaBackend(poster=_poster)
        rec = p2.measure_five_phase_replicate(
            model_name="llama3.2:3b",
            replicate=1,
            ollama=ollama,
            source=source,
            prompt=p2.PHASE2_LONG_PROMPT,
            num_predict=64,
            teardown_tail_s=0.05,
            baseline_blocks=1,
            baseline_max_blocks=1,
            baseline_min_duration_s=1.0,
            baseline_post_cooldown_s=0.0,
            max_cv_percent=10.0,
            max_drift_percent=15.0,
        )
        self.assertTrue(rec["phase_breakdown"]["conservation_verified"])
        self.assertLess(rec["phase_breakdown"]["conservation_residual_j"], 1e-6)
        phases = {s["phase"]: s for s in rec["phase_breakdown"]["segments"]}
        self.assertIn("cold_load", phases)
        self.assertIn("warm_up", phases)
        self.assertIn("prefill", phases)
        self.assertIn("decode", phases)
        self.assertIn("teardown", phases)
        self.assertGreater(phases["cold_load"]["incremental_energy_j"], 0.0)

        burst = p2.measure_amortization_burst(
            model_name="llama3.2:3b",
            burst_n=4,
            ollama=ollama,
            source=source,
            prompt=p2.PHASE2_LONG_PROMPT,
            num_predict=64,
            teardown_tail_s=0.05,
            baseline_blocks=1,
            baseline_max_blocks=1,
            baseline_min_duration_s=1.0,
            baseline_post_cooldown_s=0.0,
            max_cv_percent=10.0,
            max_drift_percent=15.0,
        )
        self.assertTrue(burst["conservation_verified"])
        self.assertEqual(len(burst["requests"]), 4)
        self.assertAlmostEqual(
            burst["empirical_e_eff_no_warmup_j"],
            burst["marginal_req_mean_inc_j"] + burst["lifecycle_overhead_inc_j"] / 4.0,
            places=2,
        )

    def test_main_cli_executes_and_writes_valid_json(self) -> None:
        import json
        import tempfile
        from unittest import mock

        source = _MockCounterSource()

        def _poster(url: str, json: dict, timeout: float):  # noqa: ARG001
            if json.get("keep_alive") == 0:
                source.advance(0.2, 24.0)
                return _MockResp({"done": True})
            if json.get("prompt") == "Hi":
                source.advance(0.6, 45.0)
                return _MockResp({"response": "Hi", "load_duration": int(0.5e9)})
            if json.get("prompt") == "Reply with OK.":
                source.advance(0.3, 35.0)
                return _MockResp({"response": "OK", "load_duration": 0})
            source.advance(0.8, 50.0)
            return _MockResp({
                "response": '{"active_mean_power_w": 35.37, "peak_kv_cache_mb": 320}',
                "load_duration": 0,
                "prompt_eval_duration": int(0.2e9),
                "eval_duration": int(0.6e9),
                "prompt_eval_count": 260,
                "eval_count": 40,
            })

        mock_ollama = OllamaBackend(poster=_poster)
        mock_ollama.list_models = lambda: ["llama3.2:3b"]  # type: ignore[method-assign]

        with tempfile.TemporaryDirectory() as tmp:
            with (
                mock.patch.object(p2, "OllamaBackend", return_value=mock_ollama),
                mock.patch.object(p2, "create_energy_source", return_value=source),
            ):
                rc = p2.main(
                    [
                        "--models",
                        "llama3.2:3b",
                        "--replicates",
                        "1",
                        "--burst-n",
                        "2",
                        "--teardown-tail",
                        "0.01",
                        "--baseline-blocks",
                        "1",
                        "--baseline-max-blocks",
                        "1",
                        "--baseline-min-duration",
                        "1.0",
                        "--baseline-post-cooldown",
                        "0.0",
                        "--output-dir",
                        tmp,
                    ]
                )
            self.assertEqual(rc, 0)
            files = list(Path(tmp).glob("phase2_lifecycle_*.json"))
            self.assertEqual(len(files), 1)
            data = json.loads(files[0].read_text(encoding="utf-8"))
            self.assertEqual(data["sensor_probe"]["method"], "linux_rapl")
            self.assertIn("quiet_ready", data["quiescence_check"])
            self.assertEqual(len(data["five_phase_runs"]), 1)
            self.assertEqual(len(data["amortization_bursts"]), 1)
            self.assertTrue(data["amortization_bursts"][0]["conservation_verified"])


if __name__ == "__main__":
    unittest.main()
