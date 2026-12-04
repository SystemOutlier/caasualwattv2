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
  VERIFIED_NETWORK_PROFILES,
  estimateNetworkTransferEnergy,
  propagateIncrementalUncertaintyJ,
  propagateDualIncrementalUncertainty,
  rectangularSemiRangeToStandardU,
  computeJoulesPerTotalToken,
  computeJoulesPerOutputToken,
  computeEdpJS,
  computeEd2pJS2
} from '../src/utils/energyCalculator';
import { RawQualityStatus } from '../src/types';

const execFileAsync = promisify(execFile);

function assert(condition: unknown, message: string): void {
  if (!condition) {
    console.error(`❌ FAILED: ${message}`);
    process.exit(1);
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
        'import json',
        'from casualwatt.domain import RawQualityStatus, map_raw_status_to_ui_badge',
        'from casualwatt.estimators import (',
        '  DEFAULT_NETWORK_PROFILE_ID,',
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
        'from casualwatt.storage.export import RESULT_CSV_COLUMNS',
        'est = NetworkEnergyEstimator()',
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
        '  "gum_rss": propagate_incremental_uncertainty_j(gross_uncertainty_j=1.5, baseline_uncertainty_w=0.4, duration_s=5.0),',
        '  "rect_u": rectangular_semi_range_to_standard_u(1.2, documented_distribution="rectangular"),',
        '  "dual_both": dual_both.as_dict(),',
        '  "dual_partial": dual_partial.as_dict(),',
        '  "default_net_profile": DEFAULT_NETWORK_PROFILE_ID,',
        '  "net_disabled": est.estimate_with_profile(100000),',
        '  "net_aslan": est.estimate_with_profile(100000, profile_id="aslan_2018_fixed_2015").joules,',
        '  "net_baliga": est.estimate_with_profile(100000, profile_id="baliga_2011_public_cloud").joules,',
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

  assert(
    computeEdpJS(42.5, 2.0) === contract.edp &&
      computeEd2pJS2(42.5, 2.0) === contract.ed2p &&
      Math.abs((computeJoulesPerTotalToken(42.5, 15) ?? -1) - (contract.j_per_total ?? -2)) < 1e-8 &&
      Math.abs((computeJoulesPerOutputToken(42.5, 5) ?? -1) - (contract.j_per_out ?? -2)) < 1e-8 &&
      computeJoulesPerOutputToken(42.5, 0) === null,
    '1.10 Python↔TS EDP, ED2P, J/total-token and J/output-token derivation parity'
  );

  // 2. Express Server Integration Tests (spawn on ephemeral port)
  const testPort = 3199;
  const baseUrl = `http://127.0.0.1:${testPort}`;
  const tsxBin = path.resolve(process.cwd(), 'node_modules/.bin/tsx');
  const serverProc = spawn(tsxBin, ['server.ts'], {
    env: { ...process.env, PORT: String(testPort), NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  const testFileId = `ci_contract_${Date.now().toString(36)}`;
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

    // Persist Result & Download Canonical CSV + Reject Path Traversal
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
    assert(postRes.status === 201, '2.7 POST /api/results persists JSON & CSV artifacts cleanly');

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

    const traversalRes = await fetch(`${baseUrl}/api/results/..%2F..%2Fetc%2Fpasswd`);
    assert(traversalRes.status === 400, '2.9 GET /api/results/:id rejects path traversal with 400');

    // Also validate frontend CSV helper aligns on required column headers
    const frontendCsv = exportCanonicalRunsToCsv([]);
    assert(
      frontendCsv.includes('ecpc_gross_j') &&
        frontendCsv.includes('lexical_overlap_score') &&
        frontendCsv.includes('edp_j_s') &&
        frontendCsv.includes('ed2p_j_s2') &&
        frontendCsv.includes('joules_per_total_token') &&
        frontendCsv.includes('joules_per_output_token') &&
        frontendCsv.includes('gross_uncertainty_semantics') &&
        frontendCsv.includes('incremental_standard_uncertainty_j') &&
        frontendCsv.includes('incremental_conservative_bound_j') &&
        frontendCsv.includes('partial_baseline_conservative_bound_j') &&
        frontendCsv.includes('network_profile_id'),
      '2.10 Frontend CSV builder aligns on canonical column names including EDP/ED2P & Rev. 3 metrological columns'
    );
  } finally {
    serverProc.kill('SIGTERM');
    await Promise.all([
      fs.unlink(path.join(resultsDir, `${testFileId}.json`)).catch(() => {}),
      fs.unlink(path.join(resultsDir, `${testFileId}.csv`)).catch(() => {})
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
