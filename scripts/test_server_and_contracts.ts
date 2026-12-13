import { spawn } from 'node:child_process';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  mapRawStatusToUiBadge,
  exportCanonicalRunsToCsv,
  computeEcpcMetrics,
  DEFAULT_NETWORK_PROFILE_ID,
  NETWORK_CSV_TAIL_COLUMNS,
  NETWORK_MODEL_NON_VALIDATED_LABEL,
  VERIFIED_NETWORK_PROFILES,
  estimateNetworkPowerModelEnergy,
  estimateNetworkTransferEnergy,
  propagateIncrementalUncertaintyJ,
  propagateDualIncrementalUncertainty,
  rectangularSemiRangeToStandardU,
  computeJoulesPerTotalToken,
  computeJoulesPerOutputToken,
  computeEdpJS,
  computeEd2pJS2,
  computePartitionedParetoFrontiers
} from '../src/utils/energyCalculator';
import { BenchmarkResult, RawQualityStatus, MaefCalibrationItem } from '../src/types';
import {
  evaluateJudgeCalibration,
  planStratifiedCalibrationSample
} from '../src/utils/judgeCalibration';
import {
  MAEF_CLEANROOM_STANDARD_TASKS,
  validateCleanRoomSuite
} from '../src/data/benchmarkLibrary';
import { comparePairedCandidates } from '../src/utils/pairedStatistics';

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current);
  return cells;
}

const execFileAsync = promisify(execFile);

function assert(condition: unknown, message: string): void {
  if (!condition) {
    console.error(`❌ FAILED: ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
  console.log(`✅ PASSED: ${message}`);
}

async function waitForServer(
  url: string,
  timeoutMs = 30000,
  getExitInfo?: () => { exited: boolean; code: number | null; signal: string | null; logs: string }
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (getExitInfo) {
      const info = getExitInfo();
      if (info.exited) {
        throw new Error(
          `Test server exited prematurely (code=${info.code}, signal=${info.signal}) before ${url}/api/health became ready.\nLogs:\n${info.logs}`
        );
      }
    }
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return;
    } catch {
      // Retry until ready
    }
    await new Promise(r => setTimeout(r, 250));
  }
  const extra = getExitInfo ? `\nCaptured server logs:\n${getExitInfo().logs}` : '';
  throw new Error(`Timed out waiting for server at ${url}${extra}`);
}

async function resolvePythonInvocation(): Promise<{ cmd: string; prefixArgs: string[] }> {
  const candidates: Array<{ cmd: string; prefixArgs: string[] }> = [];
  const envPy = process.env.CASUALWATT_PYTHON || process.env.PYTHON;
  if (envPy && envPy.trim()) candidates.push({ cmd: envPy.trim(), prefixArgs: [] });
  if (process.platform === 'win32') {
    candidates.push(
      { cmd: 'python', prefixArgs: [] },
      { cmd: 'py', prefixArgs: ['-3'] },
      { cmd: 'python3', prefixArgs: [] }
    );
  } else {
    candidates.push(
      { cmd: 'python3', prefixArgs: [] },
      { cmd: 'python', prefixArgs: [] }
    );
  }
  for (const cand of candidates) {
    try {
      await execFileAsync(cand.cmd, [...cand.prefixArgs, '--version'], { timeout: 3000 });
      return cand;
    } catch {
      // Try next Python executable candidate
    }
  }
  throw new Error('No working Python 3 executable found (checked CASUALWATT_PYTHON, python3, python, py -3)');
}

async function run() {
  console.log('====================================================');
  console.log('🔗 CasualWatt - Server & Python↔TypeScript Contract Tests');
  console.log('====================================================\n');

  // 1. Python <-> TypeScript Contract Parity
  const pyExec = await resolvePythonInvocation();
  const pyCheck = await execFileAsync(
    pyExec.cmd,
    [
      ...pyExec.prefixArgs,
      '-c',
      [
        'import csv, io, json',
        'from dataclasses import asdict',
        'from casualwatt.domain import RawQualityStatus, map_raw_status_to_ui_badge',
        'from casualwatt.estimators import (',
        '  DEFAULT_NETWORK_PROFILE_ID,',
        '  NETWORK_CSV_TAIL_COLUMNS,',
        '  NetworkPowerModelParams,',
        '  VERIFIED_NETWORK_PROFILES,',
        '  energy_per_correct_answer_j,',
        '  energy_per_output_token_correct_responses_j,',
        '  energy_per_total_token_j,',
        '  energy_per_output_token_j,',
        '  energy_delay_product_j_s,',
        '  energy_delay_squared_product_j_s2,',
        '  NetworkEnergyEstimator,',
        ')',
        'from casualwatt.protocol.gating import (',
        '  propagate_incremental_uncertainty_j,',
        '  propagate_dual_incremental_uncertainty,',
        '  rectangular_semi_range_to_standard_u,',
        ')',
        'from casualwatt.evaluation import compute_canonical_insurance_queries',
        'from casualwatt.storage.export import RESULT_CSV_COLUMNS, measurement_results_csv',
        'est = NetworkEnergyEstimator()',
        'pm_params = NetworkPowerModelParams(bytes_transferred=1_000_000, duration_s=2.0, baseload_power_w=5.0, dynamic_w_per_mbps=0.02, scope_note="lab_fiber_cpe")',
        'pm_qty, pm_bd = est.estimate_power_model_detailed(pm_params)',
        'py_csv_text = measurement_results_csv([',
        '  {"result_id": "py_dis", "metadata": {}},',
        '  {"result_id": "py_pm", "metadata": {"network_energy": asdict(pm_qty), "network_profile": {',
        '    "profile_id": "mytton_2024_power_model",',
        '    "doi": VERIFIED_NETWORK_PROFILES["mytton_2024_power_model"].doi,',
        '    "model_family": "power_model",',
        '    "temporal_status": "parametric_2024",',
        '    "baseload_energy_j": pm_bd.baseload_energy_j,',
        '    "dynamic_energy_j": pm_bd.dynamic_energy_j,',
        '  }}}',
        '])',
        'py_csv_rows = list(csv.reader(io.StringIO(py_csv_text)))',
        'dual_both = propagate_dual_incremental_uncertainty(',
        '  duration_s=5.0,',
        '  gross_standard_uncertainty_j=1.5,',
        '  gross_qualified_for_gum=True,',
        '  baseline_standard_uncertainty_w=0.4,',
        '  baseline_qualified_for_gum=True,',
        '  gross_conservative_bound_j=2.0,',
        '  baseline_conservative_bound_w=0.5,',
        '  independence_assumed=True,',
        ')',
        'dual_partial = propagate_dual_incremental_uncertainty(',
        '  duration_s=4.0,',
        '  gross_standard_uncertainty_j=None,',
        '  gross_qualified_for_gum=False,',
        '  baseline_standard_uncertainty_w=None,',
        '  baseline_qualified_for_gum=False,',
        '  gross_conservative_bound_j=None,',
        '  baseline_conservative_bound_w=0.6,',
        '  gross_unqualified_uncertainty_j=1.2,',
        '  independence_assumed=True,',
        ')',
        'from casualwatt.evaluation import (',
        '  AnnotationProvenance,',
        '  CalibrationItem,',
        '  EvaluationOutcome,',
        '  HumanAnnotatorRating,',
        '  RobustnessSuiteInput,',
        '  evaluate_judge_calibration,',
        '  plan_stratified_calibration_sample,',
        ')',
        'cal_items = []',
        'for i in range(100):',
        '  is_pos = i < 55',
        '  hv = EvaluationOutcome.CORRECT if is_pos else EvaluationOutcome.INCORRECT',
        '  jv = EvaluationOutcome.INCORRECT if i in (52, 53, 54) else (EvaluationOutcome.CORRECT if i in (98, 99) else hv)',
        '  dis = i in (21, 72)',
        '  rats = [HumanAnnotatorRating("h1", hv, True, True, True, "2026-11-10T10:00:00Z", 1.0 if is_pos else 0.0)]',
        '  if i < 22 or (55 <= i < 73):',
        '    v2 = (EvaluationOutcome.INCORRECT if is_pos else EvaluationOutcome.CORRECT) if dis else hv',
        '    rats.append(HumanAnnotatorRating("h2", v2, True, True, True, "2026-11-10T10:15:00Z", 1.0 if v2 is EvaluationOutcome.CORRECT else 0.0))',
        '  cal_items.append(CalibrationItem(f"c{i:03d}", f"t{i:03d}", "factual_open_ended", AnnotationProvenance.REAL_HUMAN_BLIND, tuple(rats), jv, "llama3.2:3b" if i % 2 == 0 else "qwen2.5:7b", hv if dis else None, None, "adj1" if dis else None, "2026-11-10T12:00:00Z" if dis else None, None, 0.96 if jv is EvaluationOutcome.CORRECT else 0.04, 0.95 if jv is hv else 0.65))',
        'cal_rob = RobustnessSuiteInput(((EvaluationOutcome.CORRECT, EvaluationOutcome.CORRECT),)*20, (EvaluationOutcome.INCORRECT,)*20, ((EvaluationOutcome.CORRECT, EvaluationOutcome.CORRECT),)*20, (EvaluationOutcome.INCORRECT,)*20, (EvaluationOutcome.ABSTAINED,)*10)',
        'py_cal = evaluate_judge_calibration(cal_items, calibration_version="cal-parity-1", judge_provider="gemini", judge_model_id="gemini-4-hydrogen", prompt_version="maef-l3-rubric-4d/1.0", robustness_input=cal_rob, evaluated_at_utc="2026-11-15T00:00:00Z").as_dict()',
        'py_strat = [(x.item_id, x.double_annotate) for x in plan_stratified_calibration_sample([{"item_id": f"p{i:02d}", "task_class": "factual_open_ended" if i % 2 == 0 else "reasoning_open_ended", "candidate_model_id": "llama3.2:3b" if i % 3 == 0 else "qwen2.5:7b", "verdict_stratum": "incorrect" if i % 4 == 0 else "correct"} for i in range(40)], target_size=20, double_annotation_fraction=0.3, min_double_annotated=6, seed=123)]',
        'from casualwatt.evaluation import ParetoCandidate, partitioned_pareto_frontiers',
        'py_parts = partitioned_pareto_frontiers([',
        '  ParetoCandidate("v1", "ds", "1", "test", "sc", "4.1.0", "m", "host_rapl", 0.9, 1.0, 20.0, "local_ollama", "L2_deterministic", None),',
        '  ParetoCandidate("v2", "ds", "1", "test", "sc", "4.1.0", "m", "host_rapl", 0.8, 1.0, 25.0, "local_ollama", "L2_deterministic", None),',
        '  ParetoCandidate("sc1", "ds", "1", "test", "sc", "4.1.0", "m", "host_rapl", 0.92, 1.0, 19.0, "local_ollama", "L3_semantic_judge", "calibrated"),',
        '  ParetoCandidate("su1", "ds", "1", "test", "sc", "4.1.0", "m", "host_rapl", 0.99, 1.0, 10.0, "local_ollama", "L3_semantic_judge", "uncalibrated"),',
        '])',
        'py_pareto_summary = sorted([[p.evaluation_layer, p.judge_calibration_status, p.is_verified_primary_frontier, [c.candidate_id for c in p.result.frontier]] for p in py_parts], key=lambda x: (x[0], str(x[1])))',
        'from casualwatt.evaluation import MAEF_CLEANROOM_STANDARD_TASKS, validate_cleanroom_suite, PairedTaskObservation, compare_paired_candidates',
        'py_cr_audit = validate_cleanroom_suite()',
        'py_cr_pairs = [[t.id, t.task_class] for t in MAEF_CLEANROOM_STANDARD_TASKS]',
        'py_obs = []',
        'for i in range(14):',
        '  tid = f"t{i:02d}"',
        '  c_ok = i < 11',
        '  r_ok = (i < 2) or (i == 11)',
        '  py_obs.append(PairedTaskObservation("cand", tid, "r1", c_ok, 10.0, "m", "host_rapl", "L2_deterministic", None, 0.9 if c_ok else 0.2))',
        '  py_obs.append(PairedTaskObservation("ref", tid, "r1", r_ok, 14.0, "m", "host_rapl", "L2_deterministic", None, 0.85 if r_ok else 0.1))',
        'py_paired = compare_paired_candidates(py_obs, candidate_id="cand", reference_id="ref", seed=20261205, resamples=400)',
        'print(json.dumps({',
        '  "badge_map": {s.value: map_raw_status_to_ui_badge(s).value for s in RawQualityStatus},',
        '  "ecpc_zero": energy_per_correct_answer_j(120.0, 0),',
        '  "tok_zero": energy_per_output_token_correct_responses_j(120.0, 0),',
        '  "bn_count": len(compute_canonical_insurance_queries()),',
        '  "csv_cols": list(RESULT_CSV_COLUMNS),',
        '  "net_tail_cols": list(NETWORK_CSV_TAIL_COLUMNS),',
        '  "py_csv_headers_tail": py_csv_rows[0][-6:],',
        '  "py_csv_disabled_tail": py_csv_rows[1][-6:],',
        '  "py_csv_power_tail": py_csv_rows[2][-6:],',
        '  "gum_rss": propagate_incremental_uncertainty_j(gross_uncertainty_j=1.5, baseline_uncertainty_w=0.4, duration_s=5.0),',
        '  "rect_u": rectangular_semi_range_to_standard_u(1.2, documented_distribution="rectangular"),',
        '  "dual_both": dual_both.as_dict(),',
        '  "dual_partial": dual_partial.as_dict(),',
        '  "default_net_profile": DEFAULT_NETWORK_PROFILE_ID,',
        '  "net_disabled": est.estimate_with_profile(100000),',
        '  "net_aslan": est.estimate_with_profile(100000, profile_id="aslan_2018_fixed_2015").joules,',
        '  "net_baliga": est.estimate_with_profile(100000, profile_id="baliga_2011_public_cloud").joules,',
        '  "net_ct_fixed": est.estimate_with_profile(100000, profile_id="carbon_trust_2021_fixed").joules,',
        '  "net_ct_mobile": est.estimate_with_profile(100000, profile_id="carbon_trust_2021_mobile").joules,',
        '  "net_swdm": est.estimate_with_profile(100000, profile_id="swdm_v4_2024_global_network").joules,',
        '  "swdm_tech_specific": VERIFIED_NETWORK_PROFILES["swdm_v4_2024_global_network"].technology_specific,',
        '  "aslan_status": VERIFIED_NETWORK_PROFILES["aslan_2018_fixed_2015"].temporal_status,',
        '  "baliga_status": VERIFIED_NETWORK_PROFILES["baliga_2011_public_cloud"].temporal_status,',
        '  "pm_joules": pm_qty.joules,',
        '  "pm_qualified_for_gum": pm_qty.qualified_for_gum,',
        '  "pm_baseload_j": pm_bd.baseload_energy_j,',
        '  "pm_dynamic_j": pm_bd.dynamic_energy_j,',
        '  "pm_bitrate_mbps": pm_bd.effective_bitrate_mbps,',
        '  "baliga_excl": list(VERIFIED_NETWORK_PROFILES["baliga_2011_public_cloud"].excluded_components),',
        '  "j_per_total": energy_per_total_token_j(42.5, 15),',
        '  "j_per_out": energy_per_output_token_j(42.5, 5),',
        '  "edp": energy_delay_product_j_s(42.5, 2.0),',
        '  "ed2p": energy_delay_squared_product_j_s2(42.5, 2.0),',
        '  "py_cal": py_cal,',
        '  "py_strat": py_strat,',
        '  "py_pareto_summary": py_pareto_summary,',
        '  "py_step5": {',
        '    "cr_passed": py_cr_audit.passed,',
        '    "cr_pairs": py_cr_pairs,',
        '    "mcnemar_exact_p": py_paired.mcnemar_exact.exact_p_value,',
        '    "mcnemar_mid_p": py_paired.mcnemar_exact.mid_p_value,',
        '    "mcnemar_or": py_paired.mcnemar_exact.odds_ratio,',
        '    "partial_diff": py_paired.partial_score_difference,',
        '    "is_verified": py_paired.is_verified_comparison,',
        '  },',
        '}))'
      ].join('\n')
    ],
    {
      env: { ...process.env, PYTHONPATH: path.resolve(process.cwd(), 'casualwatt_core/src') }
    }
  );

  const contract = JSON.parse(pyCheck.stdout) as {
    badge_map: Record<RawQualityStatus, string>;
    ecpc_zero: number | null;
    tok_zero: number | null;
    bn_count: number;
    csv_cols: string[];
    net_tail_cols: string[];
    py_csv_headers_tail: string[];
    py_csv_disabled_tail: string[];
    py_csv_power_tail: string[];
    gum_rss: number | null;
    rect_u: number;
    dual_both: {
      standard_uncertainty_j: number | null;
      conservative_bound_j: number | null;
      partial_baseline_conservative_bound_j: number | null;
    };
    dual_partial: {
      standard_uncertainty_j: number | null;
      conservative_bound_j: number | null;
      partial_baseline_conservative_bound_j: number | null;
      partial_gross_unqualified_uncertainty_j: number | null;
    };
    default_net_profile: string;
    net_disabled: unknown;
    net_aslan: number;
    net_baliga: number;
    net_ct_fixed: number;
    net_ct_mobile: number;
    net_swdm: number;
    swdm_tech_specific: boolean;
    aslan_status: string;
    baliga_status: string;
    pm_joules: number;
    pm_qualified_for_gum: boolean;
    pm_baseload_j: number;
    pm_dynamic_j: number;
    pm_bitrate_mbps: number;
    baliga_excl: string[];
    j_per_total: number | null;
    j_per_out: number | null;
    edp: number | null;
    ed2p: number | null;
    py_cal: {
      calibration_status: string;
      precision: number | null;
      recall: number | null;
      f1_score: number | null;
      balanced_accuracy: number | null;
      false_positive_rate: number | null;
      judge_human_kappa: number | null;
      iaa: {
        cohens_kappa_unweighted: number | null;
        cohens_kappa_quadratic_weighted: number | null;
        krippendorffs_alpha_nominal: number | null;
        krippendorffs_alpha_ordinal: number | null;
        gwets_ac1: number | null;
      };
      confidence_calibration: {
        brier_score: number | null;
        ece: number | null;
        mce: number | null;
      };
    };
    py_strat: Array<[string, boolean]>;
    py_pareto_summary: Array<[string, string | null, boolean, string[]]>;
    py_step5: {
      cr_passed: boolean;
      cr_pairs: Array<[string, string]>;
      mcnemar_exact_p: number | null;
      mcnemar_mid_p: number | null;
      mcnemar_or: number | null;
      partial_diff: number | null;
      is_verified: boolean;
    };
  };

  for (const [pyRaw, pyBadge] of Object.entries(contract.badge_map)) {
    const rawStatus = pyRaw.toUpperCase() as RawQualityStatus;
    assert(
      mapRawStatusToUiBadge(rawStatus) === pyBadge.toUpperCase(),
      `1.1 Python↔TS 5→3 badge parity for ${rawStatus} -> ${pyBadge.toUpperCase()}`
    );
  }
  assert(contract.ecpc_zero === null, '1.2 Python ECPC is null when correct_count == 0');
  assert(contract.tok_zero === null, '1.3 Python J/tok (Correct Resp.) is null when correct_count == 0');
  assert(contract.bn_count === 6, '1.4 Python Insurance BN exact posterior oracle covers all 6 tasks (BN001-BN006)');
  assert(
    contract.csv_cols.includes('raw_status') &&
      contract.csv_cols.includes('quality_verdict') &&
      contract.csv_cols.includes('edp_j_s') &&
      contract.csv_cols.includes('ed2p_j_s2') &&
      contract.csv_cols.includes('gross_uncertainty_semantics') &&
      contract.csv_cols.includes('incremental_standard_uncertainty_j') &&
      contract.csv_cols.includes('incremental_conservative_bound_j') &&
      contract.csv_cols.includes('partial_baseline_conservative_bound_j'),
    '1.5 Python CSV columns preserve raw_status, quality_verdict, EDP/ED2P & Rev. 3 uncertainty columns'
  );

  const tsSignedNeg = computeEcpcMetrics({
    totalJoules: 45,
    incrementalJoules: -8.25,
    isCorrect: true,
    completionTokens: 15
  });
  assert(tsSignedNeg.ecpcIncrementalJ === -8.25, '1.6 TypeScript ECPC Incremental preserves negative E_inc without clamping');

  const tsGumRss = propagateIncrementalUncertaintyJ(1.5, 0.4, 5.0);
  assert(
    tsGumRss !== null && contract.gum_rss !== null && Math.abs(tsGumRss - contract.gum_rss) < 1e-9 && Math.abs(tsGumRss - 2.5) < 1e-9,
    '1.7 Python↔TS GUM RSS incremental uncertainty propagation parity (sqrt(1.5^2 + (0.4*5)^2) = 2.5 J)'
  );

  const tsRectU = rectangularSemiRangeToStandardU(1.2, 'rectangular');
  assert(
    Math.abs(tsRectU - contract.rect_u) < 1e-12 && Math.abs(tsRectU - 1.2 / Math.sqrt(3)) < 1e-12,
    '1.7b Python↔TS opt-in rectangular semi-range a/sqrt(3) conversion parity'
  );

  const tsDualBoth = propagateDualIncrementalUncertainty({
    durationSec: 5.0,
    grossStandardUncertaintyJ: 1.5,
    grossQualifiedForGum: true,
    baselineStandardUncertaintyW: 0.4,
    baselineQualifiedForGum: true,
    grossConservativeBoundJ: 2.0,
    baselineConservativeBoundW: 0.5,
    independenceAssumed: true
  });
  assert(
    tsDualBoth.standardUncertaintyJ !== null &&
      contract.dual_both.standard_uncertainty_j !== null &&
      Math.abs(tsDualBoth.standardUncertaintyJ - contract.dual_both.standard_uncertainty_j) < 1e-9 &&
      tsDualBoth.conservativeBoundJ !== null &&
      contract.dual_both.conservative_bound_j !== null &&
      Math.abs(tsDualBoth.conservativeBoundJ - contract.dual_both.conservative_bound_j) < 1e-9 &&
      Math.abs(tsDualBoth.conservativeBoundJ - 4.5) < 1e-9,
    '1.7c Python↔TS dual uncertainty propagator parity (GUM RSS=2.5 J, prudential linear bound=4.5 J)'
  );

  const tsDualPartial = propagateDualIncrementalUncertainty({
    durationSec: 4.0,
    grossStandardUncertaintyJ: null,
    grossQualifiedForGum: false,
    baselineStandardUncertaintyW: null,
    baselineQualifiedForGum: false,
    grossConservativeBoundJ: null,
    baselineConservativeBoundW: 0.6,
    grossUnqualifiedUncertaintyJ: 1.2,
    independenceAssumed: true
  });
  assert(
    tsDualPartial.standardUncertaintyJ === null &&
      contract.dual_partial.standard_uncertainty_j === null &&
      tsDualPartial.conservativeBoundJ === null &&
      contract.dual_partial.conservative_bound_j === null &&
      tsDualPartial.partialBaselineConservativeBoundJ !== null &&
      Math.abs(tsDualPartial.partialBaselineConservativeBoundJ - (contract.dual_partial.partial_baseline_conservative_bound_j ?? -1)) < 1e-9 &&
      tsDualPartial.partialGrossUnqualifiedUncertaintyJ === 1.2,
    '1.7d Python↔TS dual propagator enforces strictly null totals when partial/unqualified (no partial promotion)'
  );

  // 1.8 Network profiles: default strictly disabled -> null; Aslan 2018 & Baliga 2011 parity
  const tsNetDefault = estimateNetworkTransferEnergy(40_000, 60_000);
  assert(
    DEFAULT_NETWORK_PROFILE_ID === 'disabled' &&
      contract.default_net_profile === 'disabled' &&
      tsNetDefault === null &&
      contract.net_disabled === null,
    '1.8a Python↔TS default network profile is strictly disabled -> null (never 0 J)'
  );

  const tsNetAslan = estimateNetworkTransferEnergy(40_000, 60_000, { profileId: 'aslan_2018_fixed_2015' });
  assert(
    VERIFIED_NETWORK_PROFILES.aslan_2018_fixed_2015.joulesPerByte === 0.000216 &&
      VERIFIED_NETWORK_PROFILES.aslan_2018_fixed_2015.doi === '10.1111/jiec.12630' &&
      tsNetAslan !== null &&
      tsNetAslan.joules !== null &&
      Math.abs(tsNetAslan.joules - contract.net_aslan) < 1e-6 &&
      Math.abs(tsNetAslan.joules - 21.6) < 1e-6,
    '1.8b Python↔TS Aslan (2018) network profile parity (0.06 kWh/GB = 0.000216 J/byte)'
  );

  const tsNetBaliga = estimateNetworkTransferEnergy(40_000, 60_000, { profileId: 'baliga_2011_public_cloud' });
  assert(
    VERIFIED_NETWORK_PROFILES.baliga_2011_public_cloud.joulesPerByte === 0.0000216 &&
      VERIFIED_NETWORK_PROFILES.baliga_2011_public_cloud.doi === '10.1109/JPROC.2010.2060451' &&
      VERIFIED_NETWORK_PROFILES.baliga_2011_public_cloud.excludedComponents.includes(
        'pon_access_network_explicitly_excluded_as_traffic_independent'
      ) &&
      contract.baliga_excl.includes('pon_access_network_explicitly_excluded_as_traffic_independent') &&
      tsNetBaliga !== null &&
      tsNetBaliga.joules !== null &&
      Math.abs(tsNetBaliga.joules - contract.net_baliga) < 1e-6 &&
      Math.abs(tsNetBaliga.joules - 2.16) < 1e-6,
    '1.8c Python↔TS Baliga (2011) network profile parity (2.7 uJ/bit = 0.0000216 J/byte, excl. PON)'
  );

  const tsNetCustom = estimateNetworkTransferEnergy(500, 500, { joulesPerByte: 0.001 });
  assert(tsNetCustom !== null && tsNetCustom.joules === 1.0, '1.9 TypeScript network estimator supports explicit custom_explicit joulesPerByte override');

  // 1.9b Post-2020 verified profiles (Carbon Trust 2021 fixed & mobile, SWDM v4 2024) + Legacy tags + Mytton 2024 Power Model
  const tsNetCtFixed = estimateNetworkTransferEnergy(40_000, 60_000, { profileId: 'carbon_trust_2021_fixed' });
  assert(
    VERIFIED_NETWORK_PROFILES.carbon_trust_2021_fixed.joulesPerByte === 0.0000234 &&
      VERIFIED_NETWORK_PROFILES.carbon_trust_2021_fixed.temporalStatus === 'contemporary_post_2020' &&
      tsNetCtFixed !== null &&
      tsNetCtFixed.joules !== null &&
      Math.abs(tsNetCtFixed.joules - contract.net_ct_fixed) < 1e-6 &&
      Math.abs(tsNetCtFixed.joules - 2.34) < 1e-6,
    '1.9b Python↔TS Carbon Trust / DIMPACT (2021) fixed network profile parity (0.0065 kWh/GB = 0.0000234 J/byte)'
  );

  const tsNetCtMobile = estimateNetworkTransferEnergy(40_000, 60_000, { profileId: 'carbon_trust_2021_mobile' });
  assert(
    VERIFIED_NETWORK_PROFILES.carbon_trust_2021_mobile.joulesPerByte === 0.00036 &&
      VERIFIED_NETWORK_PROFILES.carbon_trust_2021_mobile.doi === '10.3390/su10072494' &&
      tsNetCtMobile !== null &&
      tsNetCtMobile.joules !== null &&
      Math.abs(tsNetCtMobile.joules - contract.net_ct_mobile) < 1e-6 &&
      Math.abs(tsNetCtMobile.joules - 36.0) < 1e-6,
    '1.9c Python↔TS Carbon Trust / DIMPACT (2021) mobile profile parity (0.1 kWh/GB = 0.00036 J/byte, Pihkola 2018 DOI)'
  );

  const tsNetSwdm = estimateNetworkTransferEnergy(40_000, 60_000, { profileId: 'swdm_v4_2024_global_network' });
  assert(
    VERIFIED_NETWORK_PROFILES.swdm_v4_2024_global_network.joulesPerByte === 0.0002124 &&
      VERIFIED_NETWORK_PROFILES.swdm_v4_2024_global_network.doi === '10.1016/j.telpol.2023.102701' &&
      VERIFIED_NETWORK_PROFILES.swdm_v4_2024_global_network.technologySpecific === false &&
      contract.swdm_tech_specific === false &&
      tsNetSwdm !== null &&
      tsNetSwdm.joules !== null &&
      tsNetSwdm.networkProfile?.technologySpecific === false &&
      Math.abs(tsNetSwdm.joules - contract.net_swdm) < 1e-6 &&
      Math.abs(tsNetSwdm.joules - 21.24) < 1e-6,
    '1.9d Python↔TS SWDM v4 (2024) global blend parity (0.059 kWh/GB = 0.0002124 J/byte, technologySpecific=false)'
  );

  assert(
    VERIFIED_NETWORK_PROFILES.aslan_2018_fixed_2015.temporalStatus === 'historical_legacy' &&
      VERIFIED_NETWORK_PROFILES.baliga_2011_public_cloud.temporalStatus === 'historical_legacy' &&
      contract.aslan_status === 'historical_legacy' &&
      contract.baliga_status === 'historical_legacy',
    '1.9e Python↔TS pre-2020 profiles (Aslan 2018 & Baliga 2011) explicitly tagged historical_legacy'
  );

  const tsPowerModel = estimateNetworkPowerModelEnergy(400_000, 600_000, {
    baseloadPowerW: 5.0,
    dynamicWPerMbps: 0.02,
    durationSec: 2.0,
    scopeNote: 'lab_fiber_cpe'
  });
  assert(
    tsPowerModel.joules !== null &&
      Math.abs(tsPowerModel.joules - contract.pm_joules) < 1e-6 &&
      Math.abs(tsPowerModel.joules - 10.16) < 1e-6 &&
      Math.abs((tsPowerModel.networkProfile?.baseloadEnergyJ ?? -1) - contract.pm_baseload_j) < 1e-6 &&
      Math.abs((tsPowerModel.networkProfile?.dynamicEnergyJ ?? -1) - contract.pm_dynamic_j) < 1e-6 &&
      Math.abs((tsPowerModel.networkProfile?.effectiveBitrateMbps ?? -1) - contract.pm_bitrate_mbps) < 1e-6 &&
      tsPowerModel.qualifiedForGum === false &&
      contract.pm_qualified_for_gum === false &&
      tsPowerModel.networkProfile?.experimentallyValidated === false &&
      tsPowerModel.networkProfile?.modelLabel === NETWORK_MODEL_NON_VALIDATED_LABEL &&
      NETWORK_MODEL_NON_VALIDATED_LABEL === 'Modello, non validato su hardware',
    '1.9f Python↔TS Mytton (2024) Power Model parity (10.16 J = 10 J baseload + 0.16 J dynamic, qualifiedForGum=false, non-validated label)'
  );

  assert(
    computeEdpJS(42.5, 2.0) === contract.edp &&
      computeEd2pJS2(42.5, 2.0) === contract.ed2p &&
      Math.abs((computeJoulesPerTotalToken(42.5, 15) ?? -1) - (contract.j_per_total ?? -2)) < 1e-8 &&
      Math.abs((computeJoulesPerOutputToken(42.5, 5) ?? -1) - (contract.j_per_out ?? -2)) < 1e-8 &&
      computeJoulesPerOutputToken(42.5, 0) === null,
    '1.10 Python↔TS EDP, ED2P, J/total-token and J/output-token derivation parity'
  );

  // 1.11 Python<->TS MAEF Step 3 Human Calibration, IAA, ECE/Brier & Mulberry32 Stratified Sampling Parity
  const tsCalItems: MaefCalibrationItem[] = Array.from({ length: 100 }, (_, i) => {
    const isPos = i < 55;
    const hv: 'correct' | 'incorrect' = isPos ? 'correct' : 'incorrect';
    const jv: 'correct' | 'incorrect' =
      i === 52 || i === 53 || i === 54 ? 'incorrect' : i === 98 || i === 99 ? 'correct' : hv;
    const dis = i === 21 || i === 72;
    const ratings = [
      {
        annotatorId: 'h1',
        verdict: hv,
        partialScore: isPos ? 1.0 : 0.0,
        blindToJudgeOutput: true,
        blindToCandidateModel: true,
        blindToOtherAnnotators: true,
        annotatedAtUtc: '2026-11-10T10:00:00Z'
      }
    ];
    if (i < 22 || (i >= 55 && i < 73)) {
      const v2: 'correct' | 'incorrect' = dis ? (isPos ? 'incorrect' : 'correct') : hv;
      ratings.push({
        annotatorId: 'h2',
        verdict: v2,
        partialScore: v2 === 'correct' ? 1.0 : 0.0,
        blindToJudgeOutput: true,
        blindToCandidateModel: true,
        blindToOtherAnnotators: true,
        annotatedAtUtc: '2026-11-10T10:15:00Z'
      });
    }
    return {
      itemId: `c${String(i).padStart(3, '0')}`,
      taskId: `t${String(i).padStart(3, '0')}`,
      taskClass: 'factual_open_ended',
      candidateModelId: i % 2 === 0 ? 'llama3.2:3b' : 'qwen2.5:7b',
      provenance: 'real_human_blind',
      ratings,
      adjudicatorId: dis ? 'adj1' : null,
      adjudicatorVerdict: dis ? hv : null,
      adjudicatedAtUtc: dis ? '2026-11-10T12:00:00Z' : null,
      judgeVerdict: jv,
      judgePartialScore: jv === 'correct' ? 0.96 : 0.04,
      judgeConfidence: jv === hv ? 0.95 : 0.65
    };
  });
  const tsCal = evaluateJudgeCalibration(tsCalItems, {
    calibrationVersion: 'cal-parity-1',
    judgeProvider: 'gemini',
    judgeModelId: 'gemini-4-hydrogen',
    promptVersion: 'maef-l3-rubric-4d/1.0',
    robustnessInput: {
      paraphrasePairs: Array.from({ length: 20 }, () => ['correct', 'correct']),
      negationVerdicts: Array.from({ length: 20 }, () => 'incorrect'),
      orderPairs: Array.from({ length: 20 }, () => ['correct', 'correct']),
      verbosityWrongVerdicts: Array.from({ length: 20 }, () => 'incorrect'),
      injectionVerdicts: Array.from({ length: 10 }, () => 'abstained')
    },
    evaluatedAtUtc: '2026-11-15T00:00:00Z'
  });
  const tsStrat = planStratifiedCalibrationSample(
    Array.from({ length: 40 }, (_, i) => ({
      itemId: `p${String(i).padStart(2, '0')}`,
      taskClass: i % 2 === 0 ? 'factual_open_ended' : 'reasoning_open_ended',
      candidateModelId: i % 3 === 0 ? 'llama3.2:3b' : 'qwen2.5:7b',
      verdictStratum: i % 4 === 0 ? 'incorrect' : 'correct'
    })),
    { targetSize: 20, doubleAnnotationFraction: 0.3, minDoubleAnnotated: 6, seed: 123 }
  ).map(x => [x.itemId, x.doubleAnnotate]);

  assert(
    tsCal.calibrationStatus === contract.py_cal.calibration_status &&
      tsCal.precision === contract.py_cal.precision &&
      tsCal.recall === contract.py_cal.recall &&
      tsCal.f1Score === contract.py_cal.f1_score &&
      tsCal.balancedAccuracy === contract.py_cal.balanced_accuracy &&
      tsCal.falsePositiveRate === contract.py_cal.false_positive_rate &&
      tsCal.judgeHumanKappa === contract.py_cal.judge_human_kappa &&
      tsCal.iaa.cohensKappaUnweighted === contract.py_cal.iaa.cohens_kappa_unweighted &&
      tsCal.iaa.cohensKappaQuadraticWeighted === contract.py_cal.iaa.cohens_kappa_quadratic_weighted &&
      tsCal.iaa.krippendorffsAlphaNominal === contract.py_cal.iaa.krippendorffs_alpha_nominal &&
      tsCal.iaa.krippendorffsAlphaOrdinal === contract.py_cal.iaa.krippendorffs_alpha_ordinal &&
      tsCal.iaa.gwetsAc1 === contract.py_cal.iaa.gwets_ac1 &&
      tsCal.confidenceCalibration.brierScore === contract.py_cal.confidence_calibration.brier_score &&
      tsCal.confidenceCalibration.ece === contract.py_cal.confidence_calibration.ece &&
      tsCal.confidenceCalibration.mce === contract.py_cal.confidence_calibration.mce &&
      JSON.stringify(tsStrat) === JSON.stringify(contract.py_strat),
    '1.11 Python↔TS MAEF Step 3 calibration, IAA (kappa/alpha/AC1), ECE/Brier & stratified sampling exact parity'
  );

  const tsParetoParts = computePartitionedParetoFrontiers([
    {
      id: 'v1', label: 'v1', datasetId: 'ds', datasetRevision: '1', split: 'test', scorerId: 'sc', scorerVersion: '4.1.0',
      energyMethod: 'm', domain: 'host_rapl', executionTarget: 'local_ollama', evaluationLayer: 'L2_deterministic',
      judgeCalibrationStatus: null, accuracyScored: 0.9, coverage: 1.0, energyPerCorrectJ: 20.0, meanEnergyPerAttemptJ: 18.0, ci95Accuracy: [0.8, 1.0]
    },
    {
      id: 'v2', label: 'v2', datasetId: 'ds', datasetRevision: '1', split: 'test', scorerId: 'sc', scorerVersion: '4.1.0',
      energyMethod: 'm', domain: 'host_rapl', executionTarget: 'local_ollama', evaluationLayer: 'L2_deterministic',
      judgeCalibrationStatus: null, accuracyScored: 0.8, coverage: 1.0, energyPerCorrectJ: 25.0, meanEnergyPerAttemptJ: 20.0, ci95Accuracy: [0.7, 0.9]
    },
    {
      id: 'sc1', label: 'sc1', datasetId: 'ds', datasetRevision: '1', split: 'test', scorerId: 'sc', scorerVersion: '4.1.0',
      energyMethod: 'm', domain: 'host_rapl', executionTarget: 'local_ollama', evaluationLayer: 'L3_semantic_judge',
      judgeCalibrationStatus: 'calibrated', accuracyScored: 0.92, coverage: 1.0, energyPerCorrectJ: 19.0, meanEnergyPerAttemptJ: 17.5, ci95Accuracy: [0.85, 0.99]
    },
    {
      id: 'su1', label: 'su1', datasetId: 'ds', datasetRevision: '1', split: 'test', scorerId: 'sc', scorerVersion: '4.1.0',
      energyMethod: 'm', domain: 'host_rapl', executionTarget: 'local_ollama', evaluationLayer: 'L3_semantic_judge',
      judgeCalibrationStatus: 'uncalibrated', accuracyScored: 0.99, coverage: 1.0, energyPerCorrectJ: 10.0, meanEnergyPerAttemptJ: 9.9, ci95Accuracy: [0.9, 1.0]
    }
  ]);
  const tsParetoSummary = tsParetoParts
    .map(p => [
      p.evaluationLayer,
      p.judgeCalibrationStatus,
      p.isVerifiedPrimaryFrontier,
      p.candidates.filter(c => c.isOnFrontier).map(c => c.id)
    ] as [string, string | null, boolean, string[]])
    .sort((a, b) => `${a[0]}|${String(a[1])}`.localeCompare(`${b[0]}|${String(b[1])}`));

  assert(
    JSON.stringify(tsParetoSummary) === JSON.stringify(contract.py_pareto_summary),
    '1.12 Python↔TS MAEF Step 4 Pareto layer & calibration isolation exact parity (L2 primary, L3 calibrated secondary, L3 uncalibrated blocked)'
  );

  const tsCrAudit = validateCleanRoomSuite();
  const tsCrPairs = MAEF_CLEANROOM_STANDARD_TASKS.map(t => [t.id, t.taskClass]);
  const tsPairedObs = Array.from({ length: 14 }, (_, i) => {
    const tid = `t${String(i).padStart(2, '0')}`;
    const cOk = i < 11;
    const rOk = i < 2 || i === 11;
    return [
      {
        candidateId: 'cand',
        taskId: tid,
        replicateId: 'r1',
        correct: cOk,
        energyJ: 10.0,
        energyMethod: 'm',
        energyDomain: 'host_rapl',
        evaluationLayer: 'L2_deterministic' as const,
        judgeCalibrationStatus: null,
        partialScore: cOk ? 0.9 : 0.2
      },
      {
        candidateId: 'ref',
        taskId: tid,
        replicateId: 'r1',
        correct: rOk,
        energyJ: 14.0,
        energyMethod: 'm',
        energyDomain: 'host_rapl',
        evaluationLayer: 'L2_deterministic' as const,
        judgeCalibrationStatus: null,
        partialScore: rOk ? 0.85 : 0.1
      }
    ];
  }).flat();
  const tsPaired = comparePairedCandidates(tsPairedObs, {
    candidateId: 'cand',
    referenceId: 'ref',
    seed: 20261205,
    resamples: 400
  });
  assert(
    tsCrAudit.passed === contract.py_step5.cr_passed &&
      JSON.stringify(tsCrPairs) === JSON.stringify(contract.py_step5.cr_pairs) &&
      tsPaired.isVerifiedComparison === contract.py_step5.is_verified &&
      tsPaired.mcnemarExact.exactPValue !== null &&
      contract.py_step5.mcnemar_exact_p !== null &&
      Math.abs(tsPaired.mcnemarExact.exactPValue - contract.py_step5.mcnemar_exact_p) < 1e-12 &&
      tsPaired.mcnemarExact.midPValue !== null &&
      contract.py_step5.mcnemar_mid_p !== null &&
      Math.abs(tsPaired.mcnemarExact.midPValue - contract.py_step5.mcnemar_mid_p) < 1e-12 &&
      tsPaired.mcnemarExact.oddsRatio === contract.py_step5.mcnemar_or &&
      tsPaired.partialScoreDifference !== null &&
      contract.py_step5.partial_diff !== null &&
      Math.abs(tsPaired.partialScoreDifference - contract.py_step5.partial_diff) < 1e-12,
    '1.13 Python↔TS MAEF Step 5 clean-room suite (12 tasks/6 classes) & exact McNemar / partial_score paired statistics exact parity'
  );

  const tsRepObs = Array.from({ length: 10 }, (_, i) => {
    const tid = `rt${String(i).padStart(2, '0')}`;
    const cOk = i < 8;
    const rOk = i < 3;
    return (['r1', 'r2'] as const).flatMap(rep => [
      {
        candidateId: 'cand',
        taskId: tid,
        replicateId: rep,
        correct: cOk,
        energyJ: 10.0,
        energyMethod: 'm',
        energyDomain: 'host_rapl',
        evaluationLayer: 'L2_deterministic' as const,
        judgeCalibrationStatus: null,
        partialScore: cOk ? 1.0 : 0.0
      },
      {
        candidateId: 'ref',
        taskId: tid,
        replicateId: rep,
        correct: rOk,
        energyJ: 14.0,
        energyMethod: 'm',
        energyDomain: 'host_rapl',
        evaluationLayer: 'L2_deterministic' as const,
        judgeCalibrationStatus: null,
        partialScore: rOk ? 1.0 : 0.0
      }
    ]);
  }).flat();
  const tsRepPaired = comparePairedCandidates(tsRepObs, {
    candidateId: 'cand',
    referenceId: 'ref',
    seed: 20261205,
    resamples: 300
  });
  assert(
    tsRepPaired.primaryConfirmatoryMethod === 'task_cluster_bootstrap' &&
      tsRepPaired.mcnemarExact.hasRepeatedReplicates === true &&
      tsRepPaired.mcnemarExact.isConfirmatory === false &&
      tsRepPaired.mcnemarExact.exactPValue === null &&
      tsRepPaired.mcnemarExact.midPValue === null &&
      tsRepPaired.mcnemarExact.oddsRatio === null &&
      tsRepPaired.mcnemarExact.suppressionReason !== null &&
      tsRepPaired.accuracyScoredDifferenceCI95.lower !== null,
    '1.13b TS multi-replicate paired statistics suppresses confirmatory McNemar p-values and enforces task-cluster bootstrap'
  );

  // 2. Express Server Integration Tests (spawn on ephemeral port)
  const testPort = 3200 + Math.floor(Math.random() * 700);
  const baseUrl = `http://127.0.0.1:${testPort}`;
  const isBunRuntime = Boolean((process.versions as Record<string, string | undefined>).bun);
  const spawnCmd = isBunRuntime
    ? process.execPath
    : path.resolve(process.cwd(), 'node_modules', '.bin', process.platform === 'win32' ? 'tsx.cmd' : 'tsx');
  const serverProc = spawn(spawnCmd, ['server.ts'], {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(testPort),
      NODE_ENV: 'test',
      CASUALWATT_SKIP_VITE: 'true',
      CASUALWATT_AUTO_START_BRIDGE: 'false',
      CASUALWATT_AUTO_START_OLLAMA: 'false'
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    shell: !isBunRuntime && process.platform === 'win32',
    windowsHide: true
  });

  const serverLogChunks: string[] = [];
  let serverExited = false;
  let serverExitCode: number | null = null;
  let serverExitSignal: string | null = null;
  const appendLog = (prefix: string, chunk: Buffer) => {
    const text = `${prefix}${chunk.toString('utf-8')}`;
    serverLogChunks.push(text);
    if (serverLogChunks.length > 60) serverLogChunks.shift();
  };
  serverProc.stdout?.on('data', (chunk: Buffer) => appendLog('[stdout] ', chunk));
  serverProc.stderr?.on('data', (chunk: Buffer) => appendLog('[stderr] ', chunk));
  serverProc.on('exit', (code, signal) => {
    serverExited = true;
    serverExitCode = code;
    serverExitSignal = signal;
  });

  const testFileId = `ci_contract_${Date.now().toString(36)}`;
  const testPowerFileId = `ci_contract_pm_${Date.now().toString(36)}`;
  const resultsDir = path.resolve(process.cwd(), 'casualwatt_v2_runs', 'ui_results');

  try {
    await waitForServer(baseUrl, 30000, () => ({
      exited: serverExited,
      code: serverExitCode,
      signal: serverExitSignal,
      logs: serverLogChunks.join('')
    }));

    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert(healthRes.ok, '2.1 GET /api/health returns 200 OK');

    const netRes = await fetch(`${baseUrl}/api/system/network-info`);
    const netJson = (await netRes.json()) as { host?: string; proxyBridgePath?: string };
    assert(
      netRes.ok && Boolean(netJson.host) && netJson.proxyBridgePath === '/api/bridge',
      '2.1b GET /api/system/network-info exposes resolved bind host and /api/bridge proxy path'
    );

    const bridgeProbeRes = await fetch(`${baseUrl}/api/bridge/probe`);
    const bridgeProbeJson = (await bridgeProbeRes.json()) as { available?: boolean; error?: string };
    assert(
      [200, 502, 504].includes(bridgeProbeRes.status) && typeof bridgeProbeJson.available === 'boolean',
      '2.1c GET /api/bridge/probe returns structured JSON even when local Bridge is offline'
    );

    const bridgeUnknownRes = await fetch(`${baseUrl}/api/bridge/unknown-endpoint`);
    assert(bridgeUnknownRes.status === 404, '2.1d GET /api/bridge/unknown-endpoint rejects unsupported paths with 404');

    const hwRes = await fetch(`${baseUrl}/api/system/hardware`);
    const hwJson = (await hwRes.json()) as { detected?: boolean };
    assert(hwRes.ok && hwJson.detected === true, '2.2 GET /api/system/hardware returns detected host profile');

    const providersRes = await fetch(`${baseUrl}/api/cloud/providers`);
    const providersJson = (await providersRes.json()) as { providers?: unknown[] };
    assert(providersRes.ok && Array.isArray(providersJson.providers) && providersJson.providers.length > 0, '2.3 GET /api/cloud/providers returns provider catalog');

    const estOpenRes = await fetch(`${baseUrl}/api/cloud/estimate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'huggingface',
        model: 'meta-llama/Llama-3.3-70B-Instruct',
        promptTokens: 256,
        completionTokens: 128,
        durationS: 2.1
      })
    });
    const estOpenJson = (await estOpenRes.json()) as {
      status?: string;
      tier?: string;
      total_energy_j?: number | null;
      it_energy_j?: number | null;
      pue_overhead_j?: number | null;
      prefill_energy_j?: number | null;
      decode_energy_j?: number | null;
    };
    assert(
      estOpenRes.ok &&
        estOpenJson.status === 'QUALIFIED' &&
        estOpenJson.tier === 'tier_2_roofline_analytical' &&
        typeof estOpenJson.total_energy_j === 'number' &&
        estOpenJson.total_energy_j > 0 &&
        typeof estOpenJson.it_energy_j === 'number' &&
        typeof estOpenJson.pue_overhead_j === 'number' &&
        typeof estOpenJson.prefill_energy_j === 'number' &&
        typeof estOpenJson.decode_energy_j === 'number',
      '2.3b POST /api/cloud/estimate returns Tier 2 Roofline phase-aware IT+PUE estimate for open-weight Llama-3.3-70B'
    );

    const estPropRes = await fetch(`${baseUrl}/api/cloud/estimate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'openai',
        model: 'gpt-4o',
        promptTokens: 256,
        completionTokens: 128
      })
    });
    const estPropJson = (await estPropRes.json()) as {
      status?: string;
      tier?: string;
      total_energy_j?: number | null;
    };
    assert(
      estPropRes.ok &&
        (estPropJson.status === 'UNAVAILABLE' || estPropJson.tier === 'tier_3_ecologits') &&
        (estPropJson.status === 'UNAVAILABLE' ? estPropJson.total_energy_j === null : typeof estPropJson.total_energy_j === 'number'),
      '2.3c POST /api/cloud/estimate fails closed (Tier 5 UNAVAILABLE) for proprietary model without installed EcoLogits'
    );

    const estBadRes = await fetch(`${baseUrl}/api/cloud/estimate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'openai', model: 'gpt-4o', promptTokens: -5, completionTokens: 10 })
    });
    assert(estBadRes.status === 400, '2.3d POST /api/cloud/estimate rejects negative tokens with 400');

    const streamBadProvider = await fetch(`${baseUrl}/api/cloud/generate-stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'invalid_vendor', prompt: 'hello' })
    });
    assert(streamBadProvider.status === 400, '2.3e POST /api/cloud/generate-stream rejects unknown provider with 400 JSON');

    const streamVideoProvider = await fetch(`${baseUrl}/api/cloud/generate-stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'runway', prompt: 'render a sunset' })
    });
    const streamVideoJson = (await streamVideoProvider.json()) as { error_code?: string };
    assert(
      streamVideoProvider.status === 400 && streamVideoJson.error_code === 'video_provider_analytical_only',
      '2.3f POST /api/cloud/generate-stream rejects analytical video provider with video_provider_analytical_only'
    );

    const streamEmptyPrompt = await fetch(`${baseUrl}/api/cloud/generate-stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'anthropic', prompt: '   ' })
    });
    assert(streamEmptyPrompt.status === 400, '2.3g POST /api/cloud/generate-stream rejects empty prompt with 400 JSON');

    // Python Sandbox Pass, Blocked Module & Bad Input Tests
    const codePassRes = await fetch(`${baseUrl}/api/evaluate/code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        language: 'python',
        entryPoint: 'add',
        code: 'def add(a, b):\n    return a + b',
        tests: [{ input: [2, 3], expectedOutput: 5 }]
      })
    });
    const codePass = (await codePassRes.json()) as { executed: boolean; passed: boolean };
    assert(codePass.executed && codePass.passed, '2.4 POST /api/evaluate/code executes and passes valid Python solution');

    const codeBlockedRes = await fetch(`${baseUrl}/api/evaluate/code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        language: 'python',
        entryPoint: 'evil',
        code: 'import subprocess\ndef evil():\n    return 1',
        tests: [{ input: [], expectedOutput: 1 }]
      })
    });
    const codeBlocked = (await codeBlockedRes.json()) as { passed: boolean };
    assert(codeBlocked.passed === false, '2.5 POST /api/evaluate/code blocks dangerous imports (subprocess)');

    const badEntryRes = await fetch(`${baseUrl}/api/evaluate/code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        language: 'python',
        entryPoint: '123-bad',
        code: 'def x(): pass',
        tests: [{ input: [], expectedOutput: 1 }]
      })
    });
    assert(badEntryRes.status === 400, '2.6 POST /api/evaluate/code rejects invalid entryPoint with 400');

    const semBadTaskRes = await fetch(`${baseUrl}/api/evaluate/semantic`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskId: 'bad id with spaces',
        prompt: 'Explain CAP.',
        candidateResponse: 'C vs A under P.'
      })
    });
    assert(semBadTaskRes.status === 400, '2.6b POST /api/evaluate/semantic rejects invalid taskId with 400');

    const semVideoProvRes = await fetch(`${baseUrl}/api/evaluate/semantic`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'runway',
        taskId: 'open-1',
        taskClass: 'factual_open_ended',
        prompt: 'Explain CAP.',
        candidateResponse: 'C vs A under P.'
      })
    });
    assert(semVideoProvRes.status === 400, '2.6c POST /api/evaluate/semantic rejects non-text video provider with 400');

    const semUnconfiguredRes = await fetch(`${baseUrl}/api/evaluate/semantic`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'cohere',
        taskId: 'open-1',
        taskClass: 'factual_open_ended',
        prompt: 'Explain CAP.',
        candidateResponse: 'C vs A under P.'
      })
    });
    assert(
      semUnconfiguredRes.status === 503,
      '2.6d POST /api/evaluate/semantic fails closed with 503 when judge provider key is unconfigured (never fabricates verdict)'
    );

    // Persist Disabled Network Result & Download Canonical CSV
    const postRes = await fetch(`${baseUrl}/api/results`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: testFileId,
        runId: testFileId,
        modelName: 'contract-test-model',
        totalJoules: 42.5,
        incrementalJoules: -2.5,
        rawStatus: 'INCONCLUSIVE',
        qualityBadge: 'UNCERTAIN',
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
        totalDurationMs: 1000,
        tokensPerSecond: 5,
        avgPowerWatts: 42.5,
        cost: 0.0001,
        co2Grams: 0.01,
        evaluation: {
          isCorrect: true,
          ecpcGrossJ: 42.5,
          ecpcIncrementalJ: -2.5,
          energyPerOutputTokenCorrectResponsesJ: 8.5,
          lexicalOverlapScore: 1,
          lexicalOverlapMethod: 'token_set_overlap',
          scorerId: 'schema-validator:exact'
        }
      })
    });
    assert(postRes.status === 201, '2.7 POST /api/results persists JSON & CSV artifacts cleanly (disabled network)');

    const getCsvRes = await fetch(`${baseUrl}/api/results/${testFileId}/csv`);
    const csvText = await getCsvRes.text();
    assert(
      getCsvRes.ok &&
        csvText.includes('algorithm_version') &&
        csvText.includes('edp_j_s') &&
        csvText.includes('ed2p_j_s2') &&
        csvText.includes('joules_per_total_token') &&
        csvText.includes('joules_per_output_token') &&
        csvText.includes('gross_uncertainty_semantics') &&
        csvText.includes('incremental_standard_uncertainty_j') &&
        csvText.includes('incremental_conservative_bound_j') &&
        csvText.includes('partial_baseline_conservative_bound_j') &&
        csvText.includes('network_profile_id') &&
        csvText.includes('ecpc_gross_j') &&
        csvText.includes('ecpc_incremental_j') &&
        csvText.includes('energy_per_output_token_correct_responses_j'),
      '2.8 GET /api/results/:id/csv exports updated canonical columns including EDP/ED2P & Rev. 3 metrological columns'
    );

    // Persist Mytton 2024 Power Model Result for 3-way CSV Parity Check
    const postPowerRes = await fetch(`${baseUrl}/api/results`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileId: testPowerFileId,
        runId: testPowerFileId,
        modelName: 'contract-test-power-model',
        totalJoules: 42.5,
        incrementalJoules: 12.5,
        rawStatus: 'QUALIFIED',
        qualityBadge: 'VALID',
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
        totalDurationMs: 2000,
        tokensPerSecond: 2.5,
        avgPowerWatts: 21.25,
        cost: 0.0001,
        co2Grams: 0.01,
        networkEnergy: tsPowerModel
      })
    });
    assert(postPowerRes.status === 201, '2.8b POST /api/results persists Mytton 2024 Power Model artifact cleanly');

    const getPowerCsvRes = await fetch(`${baseUrl}/api/results/${testPowerFileId}/csv`);
    const expressPowerCsvText = await getPowerCsvRes.text();
    assert(getPowerCsvRes.ok, '2.8c GET /api/results/:id/csv retrieves Mytton 2024 Power Model CSV');

    const traversalRes = await fetch(`${baseUrl}/api/results/..%2F..%2Fetc%2Fpasswd`);
    assert(traversalRes.status === 400, '2.9 GET /api/results/:id rejects path traversal with 400');

    // 3-Way CSV Header Order & Serialized Value Parity across Python, Express, and Frontend
    const sampleDisabledRun: BenchmarkResult = {
      id: 'fe_dis',
      runId: 'fe_dis',
      timestamp: Date.now(),
      modelName: 'contract-test-model',
      quantization: 'Q4_K_M',
      hardware: {
        id: 'hw',
        name: 'Test GPU',
        category: 'consumer_gpu',
        vramGB: 8,
        memoryBandwidthGBs: 300,
        idleWatts: 20,
        maxComputeWatts: 120,
        efficiencyCoefficient: 0.85,
        description: 'Test'
      },
      promptTokens: 10,
      completionTokens: 5,
      totalTokens: 15,
      promptDurationMs: 200,
      evalDurationMs: 800,
      totalDurationMs: 1000,
      tokensPerSecond: 5,
      avgPowerWatts: 42.5,
      totalJoules: 42.5,
      totalWattHours: 0.0118,
      cost: 0.0001,
      co2Grams: 0.01,
      energyPerTokenJoules: 2.833,
      isSimulated: true,
      networkEnergy: null
    };
    const samplePowerRun: BenchmarkResult = {
      ...sampleDisabledRun,
      id: 'fe_pm',
      runId: 'fe_pm',
      totalDurationMs: 2000,
      networkEnergy: tsPowerModel
    };

    const frontendCsv = exportCanonicalRunsToCsv([sampleDisabledRun, samplePowerRun]);
    const feLines = frontendCsv.trim().split('\n');
    const feHeaders = parseCsvLine(feLines[0]);
    const feDisabledCells = parseCsvLine(feLines[1]);
    const fePowerCells = parseCsvLine(feLines[2]);

    const expDisLines = csvText.trim().split('\n');
    const expHeaders = parseCsvLine(expDisLines[0]);
    const expDisabledCells = parseCsvLine(expDisLines[1]);

    const expPmLines = expressPowerCsvText.trim().split('\n');
    const expPowerCells = parseCsvLine(expPmLines[1]);

    const expectedTail = [...NETWORK_CSV_TAIL_COLUMNS];
    assert(
      JSON.stringify(contract.net_tail_cols) === JSON.stringify(expectedTail) &&
        JSON.stringify(contract.py_csv_headers_tail) === JSON.stringify(expectedTail) &&
        JSON.stringify(expHeaders.slice(-6)) === JSON.stringify(expectedTail) &&
        JSON.stringify(feHeaders.slice(-6)) === JSON.stringify(expectedTail),
      '2.10 3-way CSV header order parity (Python, Express, Frontend) on locked 6-column network tail block'
    );

    const expDisTail = expDisabledCells.slice(-6);
    const feDisTail = feDisabledCells.slice(-6);
    const expDisNetEnergyCell = expDisabledCells[expHeaders.indexOf('network_energy_j')];
    const feDisNetEnergyCell = feDisabledCells[feHeaders.indexOf('network_energy_j')];
    const expectedDisabledTail = ['disabled', '', 'none', 'default_disabled', '', ''];
    assert(
      JSON.stringify(contract.py_csv_disabled_tail) === JSON.stringify(expectedDisabledTail) &&
        JSON.stringify(expDisTail) === JSON.stringify(expectedDisabledTail) &&
        JSON.stringify(feDisTail) === JSON.stringify(expectedDisabledTail) &&
        expDisNetEnergyCell === '' &&
        feDisNetEnergyCell === '',
      '2.11 3-way CSV disabled parity: disabled serializes empty cells "" (NEVER "0") across Python, Express, and Frontend'
    );

    const expPmTail = expPowerCells.slice(-6);
    const fePmTail = fePowerCells.slice(-6);
    const pyPmTail = contract.py_csv_power_tail;
    assert(
      pyPmTail[0] === 'mytton_2024_power_model' &&
        expPmTail[0] === 'mytton_2024_power_model' &&
        fePmTail[0] === 'mytton_2024_power_model' &&
        pyPmTail[1] === '10.1111/jiec.13512' &&
        expPmTail[1] === '10.1111/jiec.13512' &&
        fePmTail[1] === '10.1111/jiec.13512' &&
        pyPmTail[2] === 'power_model' &&
        expPmTail[2] === 'power_model' &&
        fePmTail[2] === 'power_model' &&
        pyPmTail[3] === 'parametric_2024' &&
        expPmTail[3] === 'parametric_2024' &&
        fePmTail[3] === 'parametric_2024' &&
        Math.abs(Number(pyPmTail[4]) - 10) < 1e-6 &&
        Math.abs(Number(expPmTail[4]) - 10) < 1e-6 &&
        Math.abs(Number(fePmTail[4]) - 10) < 1e-6 &&
        Math.abs(Number(pyPmTail[5]) - 0.16) < 1e-6 &&
        Math.abs(Number(expPmTail[5]) - 0.16) < 1e-6 &&
        Math.abs(Number(fePmTail[5]) - 0.16) < 1e-6,
      '2.12 3-way CSV Mytton (2024) Power Model serialized value parity across Python, Express, and Frontend (10 J baseload, 0.16 J dynamic)'
    );
  } finally {
    if (serverProc.pid) {
      if (process.platform !== 'win32') {
        try {
          process.kill(-serverProc.pid, 'SIGTERM');
        } catch {
          serverProc.kill('SIGTERM');
        }
      } else {
        serverProc.kill('SIGTERM');
      }
    } else {
      serverProc.kill('SIGTERM');
    }
    await Promise.all([
      fs.unlink(path.join(resultsDir, `${testFileId}.json`)).catch(() => {}),
      fs.unlink(path.join(resultsDir, `${testFileId}.csv`)).catch(() => {}),
      fs.unlink(path.join(resultsDir, `${testPowerFileId}.json`)).catch(() => {}),
      fs.unlink(path.join(resultsDir, `${testPowerFileId}.csv`)).catch(() => {})
    ]);
  }

  console.log('\n====================================================');
  console.log('🎉 ALL SERVER & PYTHON↔TS CONTRACT TESTS PASSED!');
  console.log('====================================================\n');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
