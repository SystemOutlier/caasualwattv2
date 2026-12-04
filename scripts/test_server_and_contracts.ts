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
  computeEd2pJS2
} from '../src/utils/energyCalculator';
import { BenchmarkResult, RawQualityStatus } from '../src/types';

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

async function waitForServer(url: string, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return;
    } catch {
      // Retry until ready
    }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for server at ${url}`);
}

async function run() {
  console.log('====================================================');
  console.log('🔗 CasualWatt - Server & Python↔TypeScript Contract Tests');
  console.log('====================================================\n');

  // 1. Python <-> TypeScript Contract Parity
  const pyCheck = await execFileAsync(
    'python3',
    [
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

  // 2. Express Server Integration Tests (spawn on ephemeral port)
  const testPort = 3200 + Math.floor(Math.random() * 700);
  const baseUrl = `http://127.0.0.1:${testPort}`;
  const tsxBin = path.resolve(process.cwd(), 'node_modules/.bin/tsx');
  const serverProc = spawn(tsxBin, ['server.ts'], {
    env: { ...process.env, PORT: String(testPort), NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true
  });

  const testFileId = `ci_contract_${Date.now().toString(36)}`;
  const testPowerFileId = `ci_contract_pm_${Date.now().toString(36)}`;
  const resultsDir = path.resolve(process.cwd(), 'casualwatt_v2_runs', 'ui_results');

  try {
    await waitForServer(baseUrl);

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
      try {
        process.kill(-serverProc.pid, 'SIGTERM');
      } catch {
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
