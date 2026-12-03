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
                # Verify OPTIONS preflight includes Private Network Access header
                opt_req = urllib.request.Request(
                    f"{base}/probe",
                    headers={"Access-Control-Request-Private-Network": "true"},
                    method="OPTIONS",
                )
                with urllib.request.urlopen(opt_req, timeout=2.0) as resp:
                    self.assertEqual(resp.status, 204)
                    self.assertEqual(resp.headers.get("Access-Control-Allow-Origin"), "*")
                    self.assertEqual(resp.headers.get("Access-Control-Allow-Private-Network"), "true")

                with urllib.request.urlopen(f"{base}/health", timeout=2.0) as resp:
                    self.assertEqual(resp.status, 200)
                    self.assertEqual(resp.headers.get("Access-Control-Allow-Private-Network"), "true")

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
                    "record_curve": False,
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
            finally:
                server.shutdown()
                server.server_close()


if __name__ == "__main__":
    unittest.main()
