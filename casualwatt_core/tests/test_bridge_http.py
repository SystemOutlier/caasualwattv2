"""Integration tests for the localhost HTTP Sensor Bridge (`/probe`, `/session/begin`, `/session/{id}/finish`)."""
from __future__ import annotations

import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request

from casualwatt.bridge.http_server import BridgeCoordinator, create_bridge_server
from casualwatt.domain import CapabilityDescriptor, EnergyReading
from casualwatt.protocol.quiescence import EnvironmentQuiescenceProbe


class _ThreadSafeClock:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.t = 1.0

    def monotonic(self) -> float:
        with self._lock:
            self.t += 0.2
            return self.t

    def sleep(self, seconds: float) -> None:
        with self._lock:
            self.t += max(seconds, 0.05)


class _BridgeMockSource:
    method = "mock-emi"
    domain = "cpu_package"
    counter_id = "pkg0"

    def __init__(self, clock: _ThreadSafeClock) -> None:
        self._clock = clock
        self._lock = threading.Lock()
        self._last_t = clock.t
        self._e = 0.0

    def read(self) -> EnergyReading:
        with self._lock:
            now = self._clock.monotonic()
            dt = max(now - self._last_t, 0.01)
            self._e += dt * 15.0
            self._last_t = now
            return EnergyReading(
                value_j=self._e,
                monotonic_s=now,
                method=self.method,
                domain=self.domain,
                counter_id=self.counter_id,
                uncertainty_j=0.1,
            )


class BridgeHttpTests(unittest.TestCase):
    def test_bridge_probe_begin_finish_pna_and_results(self) -> None:
        clk = _ThreadSafeClock()
        with tempfile.TemporaryDirectory() as tmp:
            coord = BridgeCoordinator(
                source_factory=lambda: _BridgeMockSource(clk),
                capability_prober=lambda: {
                    "cpu_package": CapabilityDescriptor(
                        method="mock-emi",
                        domain="cpu_package",
                        available=True,
                        unit="pWh",
                        provenance="unit_test",
                    )
                },
                quiescence_probe=EnvironmentQuiescenceProbe(),
                clock=clk.monotonic,
                sleeper=clk.sleep,
                results_dir=tmp,
            )
            server = create_bridge_server("127.0.0.1", 0, coordinator=coord)
            host, port = server.server_address
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            base = f"http://{host}:{port}"

            try:
                # Verify OPTIONS preflight includes Private Network Access header ONLY for allowlisted local origins
                opt_req = urllib.request.Request(
                    f"{base}/probe",
                    headers={
                        "Origin": "http://localhost:3000",
                        "Access-Control-Request-Private-Network": "true",
                    },
                    method="OPTIONS",
                )
                with urllib.request.urlopen(opt_req, timeout=2.0) as resp:
                    self.assertEqual(resp.status, 204)
                    self.assertEqual(resp.headers.get("Access-Control-Allow-Origin"), "http://localhost:3000")
                    self.assertEqual(resp.headers.get("Access-Control-Allow-Private-Network"), "true")

                # Untrusted third-party Origin must be rejected on preflight
                evil_opt = urllib.request.Request(
                    f"{base}/probe",
                    headers={
                        "Origin": "https://evil.example",
                        "Access-Control-Request-Private-Network": "true",
                    },
                    method="OPTIONS",
                )
                with self.assertRaises(urllib.error.HTTPError) as evil_ctx:
                    urllib.request.urlopen(evil_opt, timeout=2.0)
                self.assertEqual(evil_ctx.exception.code, 403)
                evil_ctx.exception.close()

                health_req = urllib.request.Request(
                    f"{base}/health",
                    headers={"Origin": "http://localhost:3000"},
                )
                with urllib.request.urlopen(health_req, timeout=2.0) as resp:
                    self.assertEqual(resp.status, 200)
                    self.assertEqual(resp.headers.get("Access-Control-Allow-Origin"), "http://localhost:3000")
                    self.assertEqual(resp.headers.get("Access-Control-Allow-Private-Network"), "true")
                    health_data = json.loads(resp.read().decode("utf-8"))
                    self.assertEqual(health_data["acquisition_policy"], "experiment_governed_only")

                with urllib.request.urlopen(f"{base}/probe", timeout=2.0) as resp:
                    probe_data = json.loads(resp.read().decode("utf-8"))
                    self.assertTrue(probe_data["available"])
                    self.assertEqual(probe_data["provider"], "mock-emi")
                    self.assertEqual(probe_data["domain"], "cpu_package")
                    self.assertIn("quiescence", probe_data)

                begin_body = json.dumps({
                    "baseline_blocks": 3,
                    "min_samples": 3,
                    "min_duration_s": 0.4,
                    "sample_interval_s": 0.1,
                    "record_curve": True,
                    "curve_interval_s": 0.02,
                    "execution_mode": "benchmark_headless",
                    "web_server_active": False,
                }).encode("utf-8")
                req_begin = urllib.request.Request(
                    f"{base}/session/begin",
                    data=begin_body,
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req_begin, timeout=3.0) as resp:
                    begun = json.loads(resp.read().decode("utf-8"))
                sid = begun["session_id"]
                self.assertEqual(len(begun["pre_block_means"]), 3)
                self.assertEqual(begun["execution_mode"], "benchmark_headless")
                self.assertFalse(begun["web_server_active"])

                import time as _t
                _t.sleep(0.08)

                req_finish = urllib.request.Request(
                    f"{base}/session/{sid}/finish", data=b"{}", method="POST"
                )
                with urllib.request.urlopen(req_finish, timeout=3.0) as resp:
                    finished = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(finished["session_id"], sid)
                self.assertGreater(finished["gross_energy_j"], 0.0)
                self.assertIn(finished["quality_verdict"], {"valid", "uncertain", "unavailable"})
                self.assertIn(finished["raw_status"], {"VALID", "QUALIFIED", "INCONCLUSIVE", "INVALID", "UNAVAILABLE"})
                self.assertEqual(len(finished["post_block_means"]), 3)
                self.assertIn("conservative_semi_range_w", finished)
                self.assertEqual(finished["gross_uncertainty_semantics"], "sensor_reported_unqualified")
                self.assertIsNone(finished["gross_uncertainty_coverage_k"])
                self.assertFalse(finished["gross_uncertainty_qualified_for_gum"])
                self.assertIsNone(finished["baseline_standard_uncertainty_w"])
                self.assertFalse(finished["baseline_estimator_se_autocorrelation_accounted"])
                self.assertIn("incremental_uncertainty_budget", finished)
                budget = finished["incremental_uncertainty_budget"]
                self.assertIsNone(budget["standard_uncertainty_j"])
                self.assertIsNone(budget["conservative_bound_j"])
                self.assertIsNotNone(budget["partial_baseline_conservative_bound_j"])
                self.assertIsNotNone(budget["partial_gross_unqualified_uncertainty_j"])
                self.assertEqual(finished["provenance"]["acquisition_policy"], "experiment_governed_only")
                self.assertEqual(finished["provenance"]["execution_mode"], "benchmark_headless")
                self.assertFalse(finished["provenance"]["web_server_active"])
                self.assertIn("sampling_stats", finished)
                if finished["samples"]:
                    s0 = finished["samples"][0]
                    self.assertIn("timestamp_utc", s0)
                    self.assertIn("actual_interval_s", s0)
                    self.assertEqual(s0["requested_interval_s"], 0.02)
                    self.assertEqual(s0["counter_id"], "pkg0")

                # Persist and retrieve a UI result file
                save_req = urllib.request.Request(
                    f"{base}/results",
                    data=json.dumps({
                        "runId": "run_test_bridge_01",
                        "modelName": "Llama 3.2 1B",
                        "qualityStatus": "VALID",
                        "rawStatus": "VALID",
                    }).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(save_req, timeout=2.0) as resp:
                    self.assertEqual(resp.status, 201)
                    saved = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(saved["file_id"], "run_test_bridge_01")

                with urllib.request.urlopen(f"{base}/results", timeout=2.0) as resp:
                    listed = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(len(listed["results"]), 1)

                with urllib.request.urlopen(f"{base}/results/run_test_bridge_01", timeout=2.0) as resp:
                    loaded = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(loaded["modelName"], "Llama 3.2 1B")

                # Finishing unknown session returns 404
                req_missing = urllib.request.Request(
                    f"{base}/session/does-not-exist/finish", data=b"{}", method="POST"
                )
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    urllib.request.urlopen(req_missing, timeout=2.0)
                self.assertEqual(ctx.exception.code, 404)
                ctx.exception.close()
            finally:
                server.shutdown()
                server.server_close()

    def test_bridge_body_size_limit_and_optional_bearer_auth(self) -> None:
        clk = _ThreadSafeClock()
        with tempfile.TemporaryDirectory() as tmp:
            coord = BridgeCoordinator(
                source_factory=lambda: _BridgeMockSource(clk),
                capability_prober=lambda: {},
                quiescence_probe=EnvironmentQuiescenceProbe(),
                clock=clk.monotonic,
                sleeper=clk.sleep,
                results_dir=tmp,
            )
            server = create_bridge_server(
                "127.0.0.1",
                0,
                coordinator=coord,
                auth_token="secret-bridge-token",
                max_body_bytes=1024,
            )
            host, port = server.server_address
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            base = f"http://{host}:{port}"
            try:
                # Unauthenticated /probe rejected with 401
                with self.assertRaises(urllib.error.HTTPError) as ctx401:
                    urllib.request.urlopen(f"{base}/probe", timeout=2.0)
                self.assertEqual(ctx401.exception.code, 401)
                ctx401.exception.close()

                # Authenticated /probe succeeds
                auth_req = urllib.request.Request(
                    f"{base}/probe",
                    headers={"Authorization": "Bearer secret-bridge-token"},
                )
                with urllib.request.urlopen(auth_req, timeout=2.0) as resp:
                    self.assertEqual(resp.status, 200)

                # Oversized body rejected with 413
                big_payload = json.dumps({"runId": "r1", "blob": "x" * 2048}).encode("utf-8")
                big_req = urllib.request.Request(
                    f"{base}/results",
                    data=big_payload,
                    headers={
                        "Content-Type": "application/json",
                        "Authorization": "Bearer secret-bridge-token",
                    },
                    method="POST",
                )
                with self.assertRaises(urllib.error.HTTPError) as ctx413:
                    urllib.request.urlopen(big_req, timeout=2.0)
                self.assertEqual(ctx413.exception.code, 413)
                ctx413.exception.close()
            finally:
                server.shutdown()
                server.server_close()

    def test_baseline_protocol_defaults_never_shortened(self) -> None:
        from casualwatt.bridge.http_server import resolve_baseline_protocol_defaults

        p13 = resolve_baseline_protocol_defaults("baseline_legacy_v1")
        self.assertEqual(p13["blocks_per_phase"], 3)
        self.assertEqual(p13["min_duration_s"], 30.0)
        self.assertFalse(p13["capture_post"])

        v2 = resolve_baseline_protocol_defaults("baseline_v2")
        self.assertEqual(v2["blocks_per_phase"], 3)
        self.assertEqual(v2["min_duration_s"], 3.0)
        self.assertTrue(v2["capture_post"])

    def test_session_gate_presets_and_bounded_overrides(self) -> None:
        clk = _ThreadSafeClock()
        with tempfile.TemporaryDirectory() as tmp:
            coord = BridgeCoordinator(
                source_factory=lambda: _BridgeMockSource(clk),
                capability_prober=lambda: {
                    "cpu_package": CapabilityDescriptor(
                        method="mock-emi",
                        domain="cpu_package",
                        available=True,
                        unit="pWh",
                        provenance="unit_test",
                    )
                },
                quiescence_probe=EnvironmentQuiescenceProbe(),
                clock=clk.monotonic,
                sleeper=clk.sleep,
                results_dir=tmp,
            )

            rw = coord.begin_session({
                "environment_mode": "real_world",
                "baseline_blocks": 1,
                "baseline_max_blocks": 1,
                "min_samples": 2,
                "min_duration_s": 0.05,
                "max_duration_s": 0.2,
                "sample_interval_s": 0.05,
                "record_curve": False,
            })
            self.assertEqual(rw["gate_config"]["preset"], "real_world_desktop")
            self.assertEqual(rw["gate_config"]["valid_max_cv_percent"], 25.0)
            self.assertEqual(rw["gate_config"]["valid_max_drift_percent"], 20.0)
            fin_rw = coord.finish_session(rw["session_id"])
            assert fin_rw is not None
            self.assertEqual(fin_rw["gate_config"]["preset"], "real_world_desktop")

            custom = coord.begin_session({
                "environment_mode": "quiet_lab",
                "gate_valid_max_cv_percent": 18.5,
                "gate_valid_max_drift_percent": 16.0,
                "baseline_blocks": 1,
                "baseline_max_blocks": 1,
                "min_samples": 2,
                "min_duration_s": 0.05,
                "max_duration_s": 0.2,
                "sample_interval_s": 0.05,
                "record_curve": False,
            })
            self.assertEqual(custom["gate_config"]["preset"], "custom")
            self.assertEqual(custom["gate_config"]["valid_max_cv_percent"], 18.5)
            self.assertEqual(custom["gate_config"]["valid_max_drift_percent"], 16.0)
            fin_custom = coord.finish_session(custom["session_id"])
            assert fin_custom is not None
            self.assertEqual(fin_custom["gate_config"]["valid_max_cv_percent"], 18.5)

            with self.assertRaises(ValueError):
                coord.begin_session({
                    "environment_mode": "real_world",
                    "gate_valid_max_cv_percent": 999.0,
                })


if __name__ == "__main__":
    unittest.main()
