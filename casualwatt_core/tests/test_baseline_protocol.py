"""Tests for pre/post baseline session workflow, P4.12 semi-range, diagnostics, and quiescence."""
from __future__ import annotations

import math
import random
from statistics import median, stdev
import unittest

from casualwatt.protocol.acquisition import AdaptiveBaselineWindowCollector, AdaptiveWindowConfig
from casualwatt.protocol.baseline import (
    BaselineProtocolConfig,
    BaselineWindow,
    PowerObservation,
    SessionBaselineAnalyzer,
    _median_influence_newey_west,
)
from casualwatt.protocol.diagnostics import ExtendedBaselineAnalyzer, iqr_filter
from casualwatt.protocol.quiescence import EnvironmentQuiescenceProbe, ExecutionEnvironmentMode
from casualwatt.protocol.session import BaselineSessionWorkflow


class _FakeClock:
    def __init__(self) -> None:
        self.t = 100.0

    def monotonic(self) -> float:
        return self.t

    def sleep(self, seconds: float) -> None:
        self.t += max(0.0, seconds)


def _window(wid: str, start: float, powers: list[float]) -> BaselineWindow:
    obs = tuple(PowerObservation(start + 0.5 * (i + 1), p) for i, p in enumerate(powers))
    return BaselineWindow(wid, start, start + 0.5 * (len(powers) + 1), obs)


def _simulate_ar1(rng: random.Random, n: int, phi: float, mean: float = 20.0, marginal_sd: float = 0.5) -> list[float]:
    """Stationary Gaussian AR(1) series with exact marginal mean and standard deviation."""
    innov_sd = marginal_sd * math.sqrt(max(0.0, 1.0 - phi * phi))
    x = rng.gauss(0.0, marginal_sd)
    out: list[float] = []
    for _ in range(n):
        x = phi * x + innov_sd * rng.gauss(0.0, 1.0)
        out.append(max(0.01, mean + x))
    return out


class BaselineProtocolTests(unittest.TestCase):
    def test_bracketed_pre_post_enforces_p412_conservative_semi_range_for_n3(self) -> None:
        cfg = BaselineProtocolConfig(
            min_samples_per_window=4,
            min_window_duration_s=1.0,
            max_cv_percent=10.0,
            max_pre_post_drift_percent=15.0,
            baseline_type="resident_floor",
        )
        analyzer = SessionBaselineAnalyzer(cfg)
        pre = (
            _window("pre1", 0.0, [20.0, 20.0, 20.0, 20.0]),
            _window("pre2", 5.0, [20.2, 20.2, 20.2, 20.2]),
            _window("pre3", 10.0, [20.4, 20.4, 20.4, 20.4]),
        )
        post = (
            _window("post1", 30.0, [21.0, 21.0, 21.0, 21.0]),
            _window("post2", 35.0, [21.0, 21.0, 21.0, 21.0]),
            _window("post3", 40.0, [21.0, 21.0, 21.0, 21.0]),
        )
        res = analyzer.analyze_blocks(
            pre=pre,
            post=post,
            method="windows-emi",
            domain="cpu_package",
            session_id="sess1",
            profile_id="prof1",
        )
        self.assertEqual(res.snapshot.stability, "stable")
        self.assertEqual(res.snapshot.baseline_type, "resident_floor")
        self.assertAlmostEqual(res.pre_median_w or 0.0, 20.2, places=6)
        self.assertAlmostEqual(res.post_median_w or 0.0, 21.0, places=6)
        # Estimate = (20.2 + 21.0)/2 = 20.6 W; enclosing conservative bound covers pre1=20.0 W (|20.0-20.6|=0.60 W)
        self.assertAlmostEqual(res.conservative_semi_range_w or 0.0, 0.6, places=6)
        self.assertGreaterEqual(res.snapshot.uncertainty_w or 0.0, 0.6)
        # Rev. 3 autocorrelation audit: 4 constant samples -> ACF unverified -> standard_uncertainty_w MUST be None
        self.assertIsNone(res.snapshot.standard_uncertainty_w)
        self.assertEqual(
            res.snapshot.standard_uncertainty_reason,
            "autocorrelation_unverified_iid_mad_se_not_gum_qualified",
        )
        self.assertFalse(res.snapshot.estimator_se_autocorrelation_accounted)
        self.assertFalse(res.within_windows_acf_verified)
        self.assertFalse(res.between_blocks_acf_verified)
        self.assertAlmostEqual(res.snapshot.conservative_bound_w or 0.0, res.snapshot.uncertainty_w or 0.0, places=9)
        self.assertEqual(res.snapshot.uncertainty_semantics, "conservative_bound_p412")

    def test_autocorrelation_inflates_se_and_reduces_effective_sample_size(self) -> None:
        cfg = BaselineProtocolConfig(min_samples_per_window=8, min_window_duration_s=1.0, max_cv_percent=15.0)
        analyzer = SessionBaselineAnalyzer(cfg)
        # Strongly positively autocorrelated drift-like ripple vs rapid alternating series with identical sorted values
        ar_vals = [10.0, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 10.8, 10.9, 11.0, 11.1]
        alt_vals = [10.0, 11.1, 10.1, 11.0, 10.2, 10.9, 10.3, 10.8, 10.4, 10.7, 10.5, 10.6]
        ws_ar = analyzer._window_statistics(_window("ar", 0.0, ar_vals))
        ws_alt = analyzer._window_statistics(_window("alt", 20.0, alt_vals))
        self.assertTrue(ws_ar.acf_verified)
        self.assertTrue(ws_alt.acf_verified)
        self.assertGreater(ws_ar.lag1_autocorrelation or 0.0, 0.5)
        self.assertLess(ws_ar.effective_sample_size, len(ar_vals))
        self.assertGreater(ws_ar.robust_se_w, ws_alt.robust_se_w)

    def test_low_power_baseline_true_relative_drift_not_diluted_by_1w_floor(self) -> None:
        cfg = BaselineProtocolConfig(
            min_samples_per_window=4,
            min_window_duration_s=1.0,
            max_cv_percent=10.0,
            max_pre_post_drift_percent=15.0,
            relative_drift_floor_w=1.0,  # Even if caller passes 1.0 W, true relative drift must NOT be diluted
        )
        analyzer = SessionBaselineAnalyzer(cfg)
        pre = (_window("pre1", 0.0, [0.20, 0.20, 0.20, 0.20]),)
        post = (_window("post1", 10.0, [0.32, 0.32, 0.32, 0.32]),)
        res = analyzer.analyze_blocks(
            pre=pre,
            post=post,
            method="low-power-rail",
            domain="dram",
            session_id="sess-low",
            profile_id="prof-low",
        )
        # True relative drift = |0.32 - 0.20| / 0.26 * 100 = 46.1538% > 15%
        self.assertAlmostEqual(res.pre_post_drift_percent or 0.0, (0.12 / 0.26) * 100.0, places=4)
        self.assertAlmostEqual(res.pre_post_drift_absolute_w or 0.0, 0.12, places=6)
        self.assertEqual(res.snapshot.stability, "unstable")
        self.assertIn("pre_post_drift_exceeds_limit", res.reasons)
        self.assertIn("low_power_baseline_true_relative_drift_applied", res.reasons)

    def test_within_window_variability_coherent_with_governing_cv_and_bounds(self) -> None:
        cfg = BaselineProtocolConfig(min_samples_per_window=4, min_window_duration_s=1.0, max_cv_percent=10.0)
        analyzer = SessionBaselineAnalyzer(cfg)
        # Identical block medians (20.0 W), so between-block CV is 0%, but huge within-window swing [15, 25] W
        noisy = [15.0, 20.0, 20.0, 25.0]
        pre = (_window("p1", 0.0, noisy), _window("p2", 5.0, noisy), _window("p3", 10.0, noisy))
        post = (_window("q1", 20.0, noisy), _window("q2", 25.0, noisy), _window("q3", 30.0, noisy))
        res = analyzer.analyze_blocks(
            pre=pre,
            post=post,
            method="linux-rapl",
            domain="cpu_package",
            session_id="sess-noisy",
            profile_id="prof-noisy",
        )
        self.assertEqual(res.snapshot.stability, "unstable")
        self.assertAlmostEqual(res.pre_between_cv_percent or 0.0, 0.0, places=6)
        self.assertGreater(res.pre_within_cv_max_percent or 0.0, 15.0)
        # Governing pre_cv_percent must reflect the worst-case within-window CV, never hide it behind 0% between-block CV
        self.assertAlmostEqual(res.pre_cv_percent or 0.0, res.pre_within_cv_max_percent or 0.0, places=6)
        # Enclosing conservative semi-range must capture within-window half-span (5.0 W), not collapse to 0.0 W
        self.assertGreaterEqual(res.conservative_semi_range_w or 0.0, 5.0)

    def test_four_blocks_fail_closed_between_block_acf_while_six_nondegenerate_blocks_enable_gum(self) -> None:
        cfg = BaselineProtocolConfig(min_samples_per_window=6, min_window_duration_s=1.0, max_cv_percent=10.0)
        analyzer = SessionBaselineAnalyzer(cfg)
        base_pattern = [20.0, 20.2, 19.9, 20.1, 20.3, 19.8, 20.0, 20.2]

        # 1. With 4 blocks per phase, within-window ACF is verified, BUT between-block ACF cannot be
        #    verified (< 6 blocks). Must NOT claim estimator_se_autocorrelation_accounted=True or GUM k=1.
        pre_4 = tuple(
            _window(f"pre4_{i}", i * 10.0, [v + 0.05 * i for v in base_pattern])
            for i in range(4)
        )
        post_4 = tuple(
            _window(f"post4_{i}", 60.0 + i * 10.0, [v + 0.4 + 0.05 * i for v in base_pattern])
            for i in range(4)
        )
        res_4 = analyzer.analyze_blocks(
            pre=pre_4,
            post=post_4,
            method="linux-rapl",
            domain="cpu_package",
            session_id="sess-n4",
            profile_id="prof-n4",
        )
        self.assertEqual(res_4.snapshot.stability, "stable")
        self.assertTrue(res_4.within_windows_acf_verified)
        self.assertFalse(res_4.between_blocks_acf_verified)
        self.assertFalse(res_4.autocorrelation_accounted)
        self.assertFalse(res_4.snapshot.estimator_se_autocorrelation_accounted)
        self.assertIsNone(res_4.snapshot.standard_uncertainty_w)
        self.assertEqual(
            res_4.snapshot.standard_uncertainty_reason,
            "between_block_autocorrelation_unverified_not_gum_qualified",
        )
        self.assertEqual(res_4.snapshot.uncertainty_semantics, "conservative_bound_p412")

        # 2. With 6+ stable blocks per phase and non-degenerate block centers, BOTH within-window
        #    and between-block sign-influence ACF are verified -> enables GUM k=1 qualification.
        offsets = [-0.08, 0.06, -0.04, 0.09, -0.05, 0.07]
        pre_6 = tuple(
            _window(f"pre6_{i}", i * 10.0, [v + off for v in base_pattern])
            for i, off in enumerate(offsets)
        )
        post_6 = tuple(
            _window(f"post6_{i}", 80.0 + i * 10.0, [v + 0.4 + off for v in base_pattern])
            for i, off in enumerate(offsets)
        )
        res_6 = analyzer.analyze_blocks(
            pre=pre_6,
            post=post_6,
            method="linux-rapl",
            domain="cpu_package",
            session_id="sess-n6",
            profile_id="prof-n6",
        )
        self.assertEqual(res_6.snapshot.stability, "stable")
        self.assertTrue(res_6.within_windows_acf_verified)
        self.assertTrue(res_6.between_blocks_acf_verified)
        self.assertTrue(res_6.autocorrelation_accounted)
        self.assertTrue(res_6.snapshot.estimator_se_autocorrelation_accounted)
        self.assertIsNotNone(res_6.snapshot.standard_uncertainty_w)
        self.assertEqual(res_6.snapshot.uncertainty_semantics, "gum_standard_k1")
        # Type B drift component = 0.4 / (2*sqrt(3)) ~= 0.11547 W must be reflected in standard_uncertainty_w
        self.assertGreater(res_6.snapshot.standard_uncertainty_w or 0.0, 0.11)

    def test_ar1_varying_coefficients_same_marginal_iid_and_outlier_robustness(self) -> None:
        cfg = BaselineProtocolConfig(min_samples_per_window=8, min_window_duration_s=1.0, max_cv_percent=20.0)
        analyzer = SessionBaselineAnalyzer(cfg)

        # 1. AR(1) series with varying phi in {0.0, 0.3, 0.6, 0.85} (averaged over 25 deterministic replicates)
        phis = (0.0, 0.3, 0.6, 0.85)
        mean_rhos: list[float] = []
        mean_vifs: list[float] = []
        mean_ses: list[float] = []
        mean_neffs: list[float] = []
        for idx, phi in enumerate(phis):
            rng = random.Random(20260411 + idx)
            rhos, vifs, ses, neffs = [], [], [], []
            for rep in range(25):
                series = _simulate_ar1(rng, n=120, phi=phi, mean=20.0, marginal_sd=0.5)
                ws = analyzer._window_statistics(_window(f"ar_{phi}_{rep}", 0.0, series))
                self.assertTrue(ws.acf_verified)
                rhos.append(ws.lag1_autocorrelation or 0.0)
                vifs.append(ws.autocorrelation_inflation)
                ses.append(ws.robust_se_w)
                neffs.append(ws.effective_sample_size)
            mean_rhos.append(sum(rhos) / len(rhos))
            mean_vifs.append(sum(vifs) / len(vifs))
            mean_ses.append(sum(ses) / len(ses))
            mean_neffs.append(sum(neffs) / len(neffs))

        for a, b in zip(mean_rhos, mean_rhos[1:]):
            self.assertLess(a, b)
        for a, b in zip(mean_vifs, mean_vifs[1:]):
            self.assertLess(a, b)
        for a, b in zip(mean_ses, mean_ses[1:]):
            self.assertLess(a, b)
        for a, b in zip(mean_neffs, mean_neffs[1:]):
            self.assertGreater(a, b)

        # 2. Independent noise with IDENTICAL marginal distribution (exact permutation of the AR(1) sample)
        rng_perm = random.Random(20260412)
        ar_sample = _simulate_ar1(rng_perm, n=120, phi=0.80, mean=20.0, marginal_sd=0.5)
        iid_same_marginal = list(ar_sample)
        rng_perm.shuffle(iid_same_marginal)
        # Marginal statistics are identical
        self.assertAlmostEqual(median(ar_sample), median(iid_same_marginal), places=12)
        self.assertAlmostEqual(stdev(ar_sample), stdev(iid_same_marginal), places=12)

        ws_ar = analyzer._window_statistics(_window("ar_same_marg", 0.0, ar_sample))
        ws_iid = analyzer._window_statistics(_window("iid_same_marg", 200.0, iid_same_marginal))
        self.assertGreater(ws_ar.autocorrelation_inflation, ws_iid.autocorrelation_inflation * 1.5)
        self.assertGreater(ws_ar.robust_se_w, ws_iid.robust_se_w * 1.2)
        self.assertLess(ws_ar.effective_sample_size, ws_iid.effective_sample_size)

        # 3. Sign-influence ACF is robust to an extreme isolated outlier (bounded O(1/n) shift),
        #    whereas raw-value lag-1 ACF collapses toward zero under the same glitch.
        corrupted = list(ar_sample)
        corrupted[17] = 5000.0  # single massive telemetry glitch
        rho_clean, vif_clean, _, ok_clean = _median_influence_newey_west(ar_sample)
        rho_glitch, vif_glitch, _, ok_glitch = _median_influence_newey_west(corrupted)
        self.assertTrue(ok_clean and ok_glitch)
        self.assertIsNotNone(rho_clean)
        self.assertIsNotNone(rho_glitch)
        # Raw lag-1 ACF collapses dramatically on the 5000 W spike
        def _raw_rho1(vals: list[float]) -> float:
            m = sum(vals) / len(vals)
            c = [v - m for v in vals]
            return sum(c[i] * c[i + 1] for i in range(len(c) - 1)) / sum(x * x for x in c)
        raw_shift = abs(_raw_rho1(ar_sample) - _raw_rho1(corrupted))
        sign_shift = abs((rho_clean or 0.0) - (rho_glitch or 0.0))
        self.assertGreater(raw_shift, 0.40)
        self.assertLessEqual(sign_shift, 10.0 / len(ar_sample))  # bounded O(1/n)
        self.assertLess(sign_shift, raw_shift / 4.0)
        self.assertGreater(vif_glitch, 1.3)

    def test_consecutive_autocorrelated_blocks_vs_independent_blocks(self) -> None:
        cfg = BaselineProtocolConfig(min_samples_per_window=6, min_window_duration_s=1.0, max_cv_percent=15.0)
        analyzer = SessionBaselineAnalyzer(cfg)
        base_noise = [-0.08, 0.06, -0.05, 0.09, -0.04, 0.07, -0.06, 0.05]

        # Same 8 block centers in monotonic/positively-autocorrelated order vs alternating order
        corr_centers = [19.65, 19.75, 19.85, 19.95, 20.05, 20.15, 20.25, 20.35]
        indep_centers = [19.65, 20.35, 19.75, 20.25, 19.85, 20.15, 19.95, 20.05]

        pre_corr = tuple(
            _window(f"pc_{i}", i * 10.0, [c + d for d in base_noise]) for i, c in enumerate(corr_centers)
        )
        post_corr = tuple(
            _window(f"qc_{i}", 100.0 + i * 10.0, [c + 0.1 + d for d in base_noise])
            for i, c in enumerate(corr_centers)
        )
        pre_indep = tuple(
            _window(f"pi_{i}", i * 10.0, [c + d for d in base_noise]) for i, c in enumerate(indep_centers)
        )
        post_indep = tuple(
            _window(f"qi_{i}", 100.0 + i * 10.0, [c + 0.1 + d for d in base_noise])
            for i, c in enumerate(indep_centers)
        )

        rep_corr = analyzer.analyze_blocks(
            pre=pre_corr,
            post=post_corr,
            method="linux-rapl",
            domain="cpu_package",
            session_id="blk-corr",
            profile_id="prof-blk",
        )
        rep_indep = analyzer.analyze_blocks(
            pre=pre_indep,
            post=post_indep,
            method="linux-rapl",
            domain="cpu_package",
            session_id="blk-indep",
            profile_id="prof-blk",
        )

        self.assertTrue(rep_corr.between_blocks_acf_verified)
        self.assertTrue(rep_indep.between_blocks_acf_verified)
        self.assertTrue(rep_corr.autocorrelation_accounted)
        self.assertTrue(rep_indep.autocorrelation_accounted)
        self.assertGreater(rep_corr.max_between_block_lag1_autocorrelation or 0.0, 0.5)
        self.assertLess(rep_corr.min_block_effective_count or 8.0, 6.0)
        self.assertGreater(rep_corr.estimator_standard_error_w or 0.0, (rep_indep.estimator_standard_error_w or 0.0) * 1.4)

    def test_quantized_signals_and_zero_mad_safeguards(self) -> None:
        cfg = BaselineProtocolConfig(min_samples_per_window=6, min_window_duration_s=1.0, max_cv_percent=10.0)
        analyzer = SessionBaselineAnalyzer(cfg)

        # 1. Coarsely quantized signal: >= 50% of samples tied at median -> MAD == 0, sd_w > 0
        quantized = [20.0, 20.0, 20.0, 20.0, 20.0, 20.0, 20.0, 20.0, 20.2, 19.8]
        ws_q = analyzer._window_statistics(_window("quant", 0.0, quantized))
        self.assertTrue(ws_q.mad_collapsed_with_variance)
        self.assertGreater(ws_q.robust_se_w, 0.0)  # Fell back to sd_w; did NOT collapse to 0
        self.assertFalse(ws_q.acf_verified)  # Continuous-density Bahadur IF invalid under MAD == 0

        pre_q = tuple(_window(f"pq_{i}", i * 10.0, quantized) for i in range(6))
        post_q = tuple(_window(f"qq_{i}", 80.0 + i * 10.0, quantized) for i in range(6))
        rep_q = analyzer.analyze_blocks(
            pre=pre_q,
            post=post_q,
            method="quantized-sensor",
            domain="cpu_package",
            session_id="sess-quant",
            profile_id="prof-quant",
        )
        self.assertFalse(rep_q.within_windows_acf_verified)
        self.assertFalse(rep_q.autocorrelation_accounted)
        self.assertFalse(rep_q.snapshot.estimator_se_autocorrelation_accounted)
        self.assertIsNone(rep_q.snapshot.standard_uncertainty_w)
        self.assertEqual(rep_q.snapshot.uncertainty_semantics, "conservative_bound_p412")
        self.assertTrue(any("mad_zero_fallback_to_sample_stdev" in r for r in rep_q.reasons))

        # 2. Constant quantized plateau: MAD == 0 and sd_w == 0 -> ACF unverified, never GUM k=1
        const = [20.0] * 8
        ws_c = analyzer._window_statistics(_window("const", 0.0, const))
        self.assertFalse(ws_c.acf_verified)
        self.assertEqual(ws_c.robust_se_w, 0.0)

    def test_monte_carlo_empirical_coverage_vs_naive_iid(self) -> None:
        """Deterministic Monte Carlo check comparing sign-influence Newey-West HAC vs naive i.i.d. MAD SE."""
        cfg = BaselineProtocolConfig(min_samples_per_window=6, min_window_duration_s=1.0, max_cv_percent=30.0)
        analyzer = SessionBaselineAnalyzer(cfg)
        rng = random.Random(20260410)
        trials = 300
        n = 60
        med_eff = math.sqrt(math.pi / 2.0)

        # A. Single-window Gaussian AR(1) across phi in {0.0, 0.5, 0.75}
        for phi in (0.0, 0.5, 0.75):
            errs: list[float] = []
            cov95_hac = 0
            cov95_iid = 0
            for t in range(trials):
                xs = _simulate_ar1(rng, n=n, phi=phi, mean=20.0, marginal_sd=1.0)
                ws = analyzer._window_statistics(_window(f"mc_{phi}_{t}", 0.0, xs))
                mad = median(tuple(abs(v - ws.center_w) for v in xs))
                sigma_iid = stdev(xs) if mad == 0.0 else 1.4826 * mad
                se_iid = med_eff * sigma_iid / math.sqrt(n)
                err = abs(ws.center_w - 20.0)
                errs.append(ws.center_w - 20.0)
                if err <= 1.96 * ws.robust_se_w:
                    cov95_hac += 1
                if err <= 1.96 * se_iid:
                    cov95_iid += 1
            rate_hac = cov95_hac / trials
            rate_iid = cov95_iid / trials
            if phi == 0.0:
                self.assertGreaterEqual(rate_hac, 0.90)
                self.assertLessEqual(rate_hac, 0.99)
            elif phi == 0.5:
                self.assertGreater(rate_hac, rate_iid + 0.05)
                self.assertGreaterEqual(rate_hac, 0.84)
            else:  # phi == 0.75
                self.assertGreater(rate_hac, rate_iid + 0.15)
                self.assertGreaterEqual(rate_hac, 0.78)

        # B. Multi-block consecutive AR(1) phase (B=8 blocks x n=20 samples, phi=0.70)
        cov95_multi_hac = 0
        cov95_multi_iid = 0
        multi_trials = 250
        for t in range(multi_trials):
            full = _simulate_ar1(rng, n=8 * 20, phi=0.70, mean=20.0, marginal_sd=1.0)
            windows = tuple(
                _window(f"mb_{t}_{b}", b * 20.0, full[b * 20 : (b + 1) * 20]) for b in range(8)
            )
            reasons: list[str] = []
            summary = analyzer._summarize_phase("pre", windows, reasons)
            center = float(summary["center"])  # type: ignore[arg-type]
            se_hac = float(summary["se"])  # type: ignore[arg-type]
            centers: tuple[float, ...] = summary["centers"]  # type: ignore[assignment]
            b_mad = median(tuple(abs(c - center) for c in centers))
            b_sig = stdev(centers) if b_mad == 0.0 else 1.4826 * b_mad
            se_iid_blk = med_eff * b_sig / math.sqrt(len(centers))
            err = abs(center - 20.0)
            if err <= 1.96 * se_hac:
                cov95_multi_hac += 1
            if err <= 1.96 * se_iid_blk:
                cov95_multi_iid += 1

        self.assertGreaterEqual(cov95_multi_hac / multi_trials, 0.90)
        self.assertGreater(cov95_multi_hac / multi_trials, cov95_multi_iid / multi_trials + 0.04)

    def test_session_workflow_adaptive_blocks_stop_when_stable(self) -> None:
        clk = _FakeClock()

        def sampler() -> float:
            clk.t += 0.25
            return 14.5

        acq_cfg = AdaptiveWindowConfig(
            min_duration_s=1.0,
            max_duration_s=4.0,
            sample_interval_s=0.25,
            min_samples=3,
            stability_tail_samples=2,
            max_tail_cv_percent=5.0,
        )
        collector = AdaptiveBaselineWindowCollector(
            sampler, acq_cfg, clock=clk.monotonic, sleeper=clk.sleep
        )
        analyzer = SessionBaselineAnalyzer(
            BaselineProtocolConfig(min_samples_per_window=3, min_window_duration_s=1.0)
        )
        wf = BaselineSessionWorkflow(
            session_id="s-adap",
            profile_id="p-adap",
            method="linux-rapl",
            domain="cpu_package",
            collector=collector,
            analyzer=analyzer,
            blocks_per_phase=3,
            max_blocks_per_phase=6,
            sleeper=clk.sleep,
        )
        wf.begin()
        clk.t += 2.0  # simulated workload window
        res = wf.finish()
        self.assertEqual(len(res.pre_acquisitions), 3)
        self.assertEqual(len(res.post_acquisitions), 3)
        self.assertIsNotNone(res.analysis)
        assert res.analysis is not None
        self.assertEqual(res.analysis.snapshot.stability, "stable")

    def test_iqr_filter_and_extended_diagnostics(self) -> None:
        clean = iqr_filter([10.0, 10.1, 9.9, 10.0, 25.0, 10.2])
        self.assertEqual(len(clean), 5)
        self.assertNotIn(25.0, clean)
        ext = ExtendedBaselineAnalyzer().analyze([(10.0, 1.0), (10.1, 1.0), (9.9, 1.0), (10.0, 1.0), (10.2, 1.0), (9.8, 1.0)])
        self.assertEqual(ext.window_count, 6)
        self.assertAlmostEqual(ext.official_median_w, 10.0, places=1)

    def test_quiescence_probe_runs_non_destructively(self) -> None:
        report = EnvironmentQuiescenceProbe().check(
            mode=ExecutionEnvironmentMode.REAL_WORLD, sample_cpu_s=0.05
        )
        self.assertEqual(report.mode, ExecutionEnvironmentMode.REAL_WORLD)
        self.assertTrue(bool(report.os_name))

    def test_compare_baseline_protocols_detects_thermal_drift_missed_by_legacy_v1(self) -> None:
        from casualwatt.protocol.baseline import compare_baseline_protocols

        cfg_v2 = BaselineProtocolConfig(
            protocol_version="baseline-v2",
            min_samples_per_window=4,
            min_window_duration_s=1.0,
            max_pre_post_drift_percent=15.0,
        )
        cfg_v1 = BaselineProtocolConfig(
            protocol_version="baseline-legacy-v1",
            min_samples_per_window=4,
            min_window_duration_s=1.0,
        )
        pre = (_window("pre1", 0.0, [10.0, 10.0, 10.0, 10.0]),)
        post = (_window("post1", 20.0, [13.5, 13.5, 13.5, 13.5]),)  # +29.8% thermal drift
        cmp = compare_baseline_protocols(
            pre=pre,
            post=post,
            method="linux-rapl",
            domain="cpu_package",
            session_id="sess-cmp",
            profile_id="prof-cmp",
            v2_config=cfg_v2,
            legacy_config=cfg_v1,
        )
        self.assertEqual(cmp["v1_stability"], "stable")  # blind to post drift
        self.assertEqual(cmp["v2_stability"], "unstable")  # catches thermal drift
        self.assertGreater(cmp["power_delta_w"], 1.5)


if __name__ == "__main__":
    unittest.main()
