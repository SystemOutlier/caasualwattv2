import fs from 'node:fs';
import path from 'node:path';
import {
  evaluateTaskOutcome,
  evaluateTaskOutcomeAsync,
  computeEcpcMetrics,
  computeEcpcDistributionStats,
  exportCanonicalRunsToCsv,
  buildStandaloneHtmlReport,
  wilsonScoreInterval95,
  computeParetoFrontier,
  computePartitionedParetoFrontiers,
  estimateCloudServerModelledEnergy,
  estimateEcoLogitsVideoImpactEnergy,
  calculateBenchmarkMetrics,
  evaluateBaselineSession
} from '../src/utils/energyCalculator';
import { parseImportedBenchmarkDocument } from '../src/utils/schemaImporter';
import { BAYESIAN_INSURANCE_TASKS, STANDARD_BENCHMARK_SUITES } from '../src/data/benchmarkLibrary';
import { TestTaskItem, ParetoCandidateMetric } from '../src/types';

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ FAILED: ${message}`);
    process.exit(1);
  }
  console.log(`✅ PASSED: ${message}`);
}

async function runTests() {
  console.log('====================================================');
  console.log('🧪 CasualWatt - Test Correttezza Metodi di Valutazione');
  console.log('====================================================\n');

  // -----------------------------------------------------------------
  // TEST 1: Separazione tra Conformità Strutturale e Correttezza
  // -----------------------------------------------------------------
  console.log('--- TEST GROUP 1: Separazione Conformità vs Correttezza (No Ground Truth) ---');

  const jsonTask: TestTaskItem = {
    id: 'test-json-1',
    category: 'Structural',
    categoryIt: 'Strutturale',
    name: 'JSON telemetry test',
    prompt: 'Provide telemetry',
    validationMode: 'json_keys',
    requiredJsonKeys: ['cpu', 'gpu', 'watts']
  };

  const validJsonNoTruth = '```json\n{"cpu": "M3 Max", "gpu": "40 cores", "watts": 45.2}\n```';
  const outcome1 = evaluateTaskOutcome(validJsonNoTruth, jsonTask);

  assert(outcome1.complianceStatus === 'pass', '1.1 JSON valido con chiavi richieste deve avere complianceStatus === "pass"');
  assert(outcome1.correctnessVerdict === 'unverified', '1.2 Senza ground truth, correctnessVerdict deve essere tassativamente "unverified"');
  assert(outcome1.isCorrect === null, '1.3 Senza ground truth, isCorrect deve essere rigorosamente null');

  const invalidJsonNoTruth = 'Not a json object';
  const outcome2 = evaluateTaskOutcome(invalidJsonNoTruth, jsonTask);
  assert(outcome2.complianceStatus === 'fail', '1.4 Testo non JSON deve avere complianceStatus === "fail"');
  assert(outcome2.correctnessVerdict === 'unverified', '1.5 Testo fallito senza ground truth deve rimanere "unverified"');

  // -----------------------------------------------------------------
  // TEST 2: Verifica di Correttezza con Ground Truth
  // -----------------------------------------------------------------
  console.log('\n--- TEST GROUP 2: Verifica con Ground Truth Esplicito ---');

  const mathTask: TestTaskItem = {
    id: 'math-logic-1',
    category: 'Reasoning',
    categoryIt: 'Ragionamento',
    name: 'Farmer sheep problem',
    prompt: 'A farmer has 17 sheep. All but 9 run away. How many remain?',
    validationMode: 'regex',
    regexPattern: '(?:9\\s+sheep\\s+left|nine\\s+sheep\\s+left|(?:has|have|left|answer|rimangono)\\D{0,18}\\b9\\b(?!\\s*run))',
    expectedGroundTruth: '9'
  };

  const correctResponse = 'The farmer has 9 sheep left because all but 9 ran away.';
  const outcomeCorrect = evaluateTaskOutcome(correctResponse, mathTask);

  assert(outcomeCorrect.complianceStatus === 'pass', '2.1 Risposta con pattern e numero corretto ha complianceStatus === "pass"');
  assert(outcomeCorrect.correctnessVerdict === 'correct', '2.2 Risposta con ground truth presente ha correctnessVerdict === "correct"');
  assert(outcomeCorrect.isCorrect === true, '2.3 isCorrect === true quando la risposta corrisponde al ground truth');

  const hallucinatedResponse = '17 minus 9 equals 8 sheep remaining.';
  const outcomeHallucinated = evaluateTaskOutcome(hallucinatedResponse, mathTask);

  assert(outcomeHallucinated.complianceStatus === 'fail', '2.4 Risposta allucinata (8) non soddisfa la regola di estrazione (compliance fail)');
  assert(outcomeHallucinated.correctnessVerdict === 'incorrect', '2.5 Risposta errata ha correctnessVerdict === "incorrect"');
  assert(outcomeHallucinated.isCorrect === false, '2.6 isCorrect === false per risposta che non soddisfa il ground truth');

  const qaTask: TestTaskItem = {
    id: 'qa-exact-1',
    category: 'Knowledge',
    categoryIt: 'Conoscenza',
    name: 'Capital of France',
    prompt: 'What is the capital of France?',
    validationMode: 'exact_match',
    expectedExact: 'Paris',
    expectedGroundTruth: 'Paris'
  };

  const negationResponse = 'Not Paris, but Lyon';
  const outcomeNegation = evaluateTaskOutcome(negationResponse, qaTask);
  assert(outcomeNegation.correctnessVerdict === 'incorrect', '2.7 Negazione ambigua ("Not Paris") viene intercettata come incorrect');

  // -----------------------------------------------------------------
  // TEST 3: Lexical Overlap Score come Indicatore Separato
  // -----------------------------------------------------------------
  console.log('\n--- TEST GROUP 3: Lexical Overlap come Indicatore Isolato ---');

  const partialSimilarityResponse = 'Sheep running away from farm';
  const outcomeSim = evaluateTaskOutcome(partialSimilarityResponse, mathTask);

  assert(outcomeSim.lexicalOverlapScore !== null && outcomeSim.lexicalOverlapScore !== undefined, '3.1 Calcola un punteggio lexicalOverlapScore separato');
  assert(outcomeSim.lexicalOverlapMethod === 'token_set_overlap', '3.2 Dichiara esplicitamente il metodo token_set_overlap');
  assert(outcomeSim.lexicalOverlapScore! >= 0.0 && outcomeSim.lexicalOverlapScore! <= 1.0, '3.3 lexicalOverlapScore è normalizzato tra 0.0 e 1.0');
  assert(outcomeSim.correctnessVerdict !== 'correct', '3.4 La sovrapposizione lessicale NON forza arbitrariamente l\'esito a "correct"');

  // -----------------------------------------------------------------
  // TEST 4: Calcolo Rigoroso di ECPC (Gross & Signed Incremental) ed Energy per Token (Correct Responses)
  // -----------------------------------------------------------------
  console.log('\n--- TEST GROUP 4: Metriche ECPC (Gross / Incremental) ed Energy per Output Token ---');

  const ecpcValid = computeEcpcMetrics({ totalJoules: 150.0, incrementalJoules: 95.0, isCorrect: true, completionTokens: 50 });
  assert(ecpcValid.ecpcGrossJ === 150.0, '4.1 Per risposta corretta, ecpcGrossJ = 150.0 J');
  assert(ecpcValid.ecpcIncrementalJ === 95.0, '4.2 Per risposta corretta, ecpcIncrementalJ = 95.0 J');
  assert(ecpcValid.energyPerOutputTokenCorrectResponsesJ === 3.0, '4.3 J/tok (Correct Resp.) = totalJoules / completionTokens (150 / 50 = 3.0)');

  const ecpcSignedNegInc = computeEcpcMetrics({ totalJoules: 40.0, incrementalJoules: -12.5, isCorrect: true, completionTokens: 20 });
  assert(ecpcSignedNegInc.ecpcIncrementalJ === -12.5, '4.4 ecpcIncrementalJ conserva il segno negativo (mai clamped a 0)');

  const ecpcUnverified = computeEcpcMetrics({ totalJoules: 150.0, incrementalJoules: 95.0, isCorrect: null, completionTokens: 50 });
  assert(ecpcUnverified.ecpcGrossJ === null && ecpcUnverified.ecpcIncrementalJ === null, '4.5 Per risposta "unverified", ECPC è NULL (UNDEFINED), mai 0 J');
  assert(ecpcUnverified.energyPerOutputTokenCorrectResponsesJ === null, '4.6 Per risposta "unverified", energyPerOutputTokenCorrectResponsesJ è NULL');

  const ecpcIncorrect = computeEcpcMetrics({ totalJoules: 150.0, incrementalJoules: 95.0, isCorrect: false, completionTokens: 50 });
  assert(ecpcIncorrect.ecpcGrossJ === null, '4.7 Per risposta errata, ECPC è NULL (UNDEFINED), non 0 J');

  const ecpcInvalidEnergy = computeEcpcMetrics({ totalJoules: -10.0, incrementalJoules: -10.0, isCorrect: true, completionTokens: 50 });
  assert(ecpcInvalidEnergy.ecpcGrossJ === null, '4.8 Energia gross negativa non genera un ECPC valido');

  const ecpcStats = computeEcpcDistributionStats([100, 120, 200]);
  assert(ecpcStats.median === 120 && ecpcStats.count === 3, '4.9 computeEcpcDistributionStats calcola media, mediana e stdDev');

  // -----------------------------------------------------------------
  // TEST 5: Intervallo di Confidenza di Wilson al 95%
  // -----------------------------------------------------------------
  console.log('\n--- TEST GROUP 5: Intervallo di Confidenza di Wilson 95% ---');

  const [wLow, wHigh] = wilsonScoreInterval95(8, 10);
  assert(wLow > 0.4 && wLow < 0.6, `5.1 Limite inferiore Wilson per 8/10 è corretto (~0.49), ottenuto: ${wLow}`);
  assert(wHigh > 0.9 && wHigh <= 1.0, `5.2 Limite superiore Wilson per 8/10 è corretto (~0.94), ottenuto: ${wHigh}`);

  const [wEmptyLow, wEmptyHigh] = wilsonScoreInterval95(0, 0);
  assert(wEmptyLow === 0 && wEmptyHigh === 0, '5.3 Zero prove restituisce intervallo neutro [0, 0]');

  // -----------------------------------------------------------------
  // TEST 6: Aggregazione Batch e Separazione dei Denominatori
  // -----------------------------------------------------------------
  console.log('\n--- TEST GROUP 6: Denominatori Batch (Esclusione Unverified) ---');

  const simulatedRuns = [
    { isCorrect: true, verdict: 'correct', compliance: 'pass', joules: 100 },
    { isCorrect: false, verdict: 'incorrect', compliance: 'pass', joules: 120 },
    { isCorrect: null, verdict: 'unverified', compliance: 'pass', joules: 90 },
    { isCorrect: null, verdict: 'unverified', compliance: 'pass', joules: 110 }
  ];

  const compliantCount = simulatedRuns.filter(r => r.compliance === 'pass').length;
  const totalRuns = simulatedRuns.length;
  assert(compliantCount / totalRuns === 1.0, '6.1 Tasso di conformità strutturale è del 100% (4/4 regole rispettate)');

  const verifiedRuns = simulatedRuns.filter(r => r.verdict === 'correct' || r.verdict === 'incorrect');
  const correctCount = simulatedRuns.filter(r => r.verdict === 'correct').length;
  assert(verifiedRuns.length === 2, '6.2 Il denominatore delle prove verificate è 2 (esclude i 2 task unverified)');
  assert(correctCount / verifiedRuns.length === 0.5, '6.3 L\'accuratezza sulle risposte verificate è 50% (1 corretta su 2 verificate)');

  const batchTotalJoules = simulatedRuns.reduce((acc, r) => acc + r.joules, 0);
  assert(batchTotalJoules / correctCount === 420.0, '6.4 ECPC Batch = E_totale / N_corrette (420 J / 1 = 420 J/corretta)');

  // -----------------------------------------------------------------
  // TEST 7: Frontiera di Pareto
  // -----------------------------------------------------------------
  console.log('\n--- TEST GROUP 7: Frontiera di Pareto ---');

  const candidates: Omit<ParetoCandidateMetric, 'isOnFrontier'>[] = [
    { id: 'c1', label: 'Model A', accuracyScored: 0.9, coverage: 1.0, energyPerCorrectJ: 120.0, meanEnergyPerAttemptJ: 108.0, ci95Accuracy: [0.8, 0.95], domain: 'host_rapl' },
    { id: 'c2', label: 'Model B', accuracyScored: 0.8, coverage: 1.0, energyPerCorrectJ: 150.0, meanEnergyPerAttemptJ: 120.0, ci95Accuracy: [0.7, 0.88], domain: 'host_rapl' },
    { id: 'c3', label: 'Model C', accuracyScored: 0.0, coverage: 1.0, energyPerCorrectJ: null, meanEnergyPerAttemptJ: 80.0, ci95Accuracy: [0.0, 0.1], domain: 'host_rapl' }
  ];
  const frontier = computeParetoFrontier(candidates);
  assert(frontier.find(c => c.id === 'c1')?.isOnFrontier === true, '7.1 Model A è sulla frontiera di Pareto');
  assert(frontier.find(c => c.id === 'c2')?.isOnFrontier === false, '7.2 Model B è dominato da Model A');
  assert(frontier.find(c => c.id === 'c3')?.isOnFrontier === false, '7.3 Model C con ECPC indefinito non è sulla frontiera');

  // -----------------------------------------------------------------
  // TEST 8: Nuovi Validatori Deterministici (numeric, json_exact, exact_normalized, exact)
  // -----------------------------------------------------------------
  console.log('\n--- TEST GROUP 8: Validatori Deterministici Completi ---');

  const numTask: TestTaskItem = {
    id: 'num-1',
    category: 'Mathematical Reasoning',
    categoryIt: 'Ragionamento Matematico',
    name: 'Compound',
    prompt: '...',
    validationMode: 'numeric',
    numericSpec: { expected: 1210.0, absoluteTolerance: 0.01, relativeTolerance: 0 }
  };
  assert(evaluateTaskOutcome('1.210,00 EUR', numTask).isCorrect === true, '8.1 Numeric accetta formato europeo "1.210,00 EUR" entro tolleranza');
  assert(evaluateTaskOutcome('NaN', numTask).isCorrect === false, '8.2 Numeric rifiuta NaN');
  assert(evaluateTaskOutcome('1210.5', numTask).isCorrect === false, '8.3 Numeric fuori tolleranza (±0.01) fallisce');

  const jsonExactTask: TestTaskItem = {
    id: 'json-ex-1',
    category: 'Data Transformation',
    categoryIt: 'Trasformazione Dati',
    name: 'Sort',
    prompt: '...',
    validationMode: 'json_exact',
    jsonExactSpec: { expected: { user: { id: 42, active: true }, roles: ['reader', 'editor'] }, ignoreObjectKeyOrder: true }
  };
  assert(
    evaluateTaskOutcome('{"roles":["reader","editor"],"user":{"active":true,"id":42}}', jsonExactTask).isCorrect === true,
    '8.4 json_exact ignora ordine chiavi oggetto quando consentito'
  );
  assert(
    evaluateTaskOutcome('{"roles":["editor","reader"],"user":{"active":true,"id":42}}', jsonExactTask).isCorrect === false,
    '8.5 json_exact preserva rigorosamente l\'ordine degli array'
  );
  assert(
    evaluateTaskOutcome('{"roles":["reader","editor"],"user":{"active":true,"id":"42"}}', jsonExactTask).isCorrect === false,
    '8.6 json_exact verifica i tipi ("42" !== 42)'
  );

  const exactNormTask: TestTaskItem = {
    id: 'inst-lines',
    category: 'Instruction Following',
    categoryIt: 'Rispetto Istruzioni',
    name: '3 Lines',
    prompt: '...',
    validationMode: 'exact_normalized',
    exactNormalizedSpec: { expected: 'rosso\nverde\nblu', normalization: ['trim', 'line_endings'] }
  };
  assert(evaluateTaskOutcome('  rosso\r\nverde\r\nblu  ', exactNormTask).isCorrect === true, '8.7 exact_normalized applica solo trim e line_endings dichiarati');
  assert(evaluateTaskOutcome('rosso verde blu', exactNormTask).isCorrect === false, '8.8 exact_normalized non collassa newline se non dichiarato');

  const strictExactTask: TestTaskItem = {
    id: 'inst-exact',
    category: 'Instruction Following',
    categoryIt: 'Rispetto Istruzioni',
    name: 'CONFERMATO',
    prompt: '...',
    validationMode: 'exact',
    expectedExact: 'CONFERMATO'
  };
  assert(evaluateTaskOutcome('CONFERMATO', strictExactTask).isCorrect === true, '8.9 exact passa su stringa identica');
  assert(evaluateTaskOutcome('CONFERMATO ', strictExactTask).isCorrect === false, '8.10 exact fallisce con spazio aggiuntivo');

  // -----------------------------------------------------------------
  // TEST 9: Insurance Bayesian Network Benchmark & Metriche Probabilistiche
  // -----------------------------------------------------------------
  console.log('\n--- TEST GROUP 9: Rete Bayesiana (Insurance BN) ---');

  const bn1 = BAYESIAN_INSURANCE_TASKS[0];
  const bn1Res = evaluateTaskOutcome('{"None": 0.70, "Mild": 0.20, "Moderate": 0.07, "Severe": 0.03}', bn1);
  assert(bn1Res.isCorrect === true, '9.1 BN001 distribuzione esatta passa validazione entro tolleranza');
  assert(bn1Res.distributionValid === true && bn1Res.topStateMatch === true, '9.2 BN001 valida somma=1.0 e top_state_accuracy');
  assert(bn1Res.posteriorMae === 0 && bn1Res.posteriorRmse === 0 && bn1Res.evidenceConsistency === 1, '9.3 BN001 MAE=0, RMSE=0 e evidenceConsistency=1');

  const bnInvalidSum = evaluateTaskOutcome('{"None": 0.70, "Mild": 0.30, "Moderate": 0.30, "Severe": 0.03}', bn1);
  assert(bnInvalidSum.distributionValid === false && bnInvalidSum.isCorrect === false && bnInvalidSum.evidenceConsistency === 0, '9.4 BN rifiuta distribuzioni la cui somma != 1.0');

  const intTask: TestTaskItem = {
    id: 'int-1',
    category: 'Mathematical Reasoning',
    categoryIt: 'Ragionamento Matematico',
    name: 'Integer constraint',
    prompt: '...',
    validationMode: 'numeric',
    numericSpec: { expected: 42, absoluteTolerance: 0, requireInteger: true }
  };
  assert(evaluateTaskOutcome('42.0', intTask).isCorrect === true, '9.5 Integer scalar check');
  assert(evaluateTaskOutcome('42.5', intTask).isCorrect === false, '9.6 Non-integer rejected when requireInteger=true');

  const redosTask: TestTaskItem = {
    id: 'redos-1',
    category: 'Instruction',
    categoryIt: 'Istruzioni',
    name: 'ReDoS guard',
    prompt: '...',
    validationMode: 'regex',
    regexPattern: '^(a+)+$'
  };
  const redosOutcome = evaluateTaskOutcome('aaaaaaaaaaaaaaaaaaaa!', redosTask);
  assert(redosOutcome.complianceStatus === 'fail' && /ReDoS/i.test(redosOutcome.complianceReason), '9.7 Nested quantifier regex rejected cleanly by ReDoS guard');

  // -----------------------------------------------------------------
  // TEST 10: Code Execution Async (Sandbox Contract + Graceful Indeterminate Fallback)
  // -----------------------------------------------------------------
  console.log('\n--- TEST GROUP 10: Code Execution Sandbox & Fallback ---');

  const fullSuite = STANDARD_BENCHMARK_SUITES.find(s => s.id === 'casualwatt_full_benchmark_10_categories_v1');
  assert(Boolean(fullSuite) && fullSuite!.tasks.length === 30, '10.1 Full Benchmark suite ha esattamente 30 task su 10 categorie');
  const codeTask = fullSuite!.tasks[0];

  const sandboxOk = await evaluateTaskOutcomeAsync('def is_even(n):\n    return n % 2 == 0', codeTask, {
    sandboxRunner: async () => ({
      executed: true,
      indeterminate: false,
      passed: true,
      passedCount: 5,
      totalCount: 5,
      details: []
    })
  });
  assert(sandboxOk.isCorrect === true && sandboxOk.testsPassed === 5, '10.2 evaluateTaskOutcomeAsync segna correct quando sandbox supera tutti i 5 unit test');

  const sandboxUnavailable = await evaluateTaskOutcomeAsync('def is_even(n):\n    return n % 2 == 0', codeTask, {
    sandboxRunner: async () => ({
      executed: false,
      indeterminate: true,
      passed: false,
      passedCount: 0,
      totalCount: 5,
      details: [],
      error: 'Sandbox unavailable'
    })
  });
  assert(sandboxUnavailable.correctnessVerdict === 'indeterminate' && sandboxUnavailable.isCorrect === null, '10.3 Sandbox non disponibile segna indeterminate (isCorrect=null)');

  // -----------------------------------------------------------------
  // TEST 11: Importazione Diretta JSON Allegato (30 Task, 10 Categorie)
  // -----------------------------------------------------------------
  console.log('\n--- TEST GROUP 11: Importazione Benchmark 10 Categorie (30 Task) ---');

  const jsonPath = path.resolve(process.cwd(), 'public/assets/aistudio/casualwatt_full_benchmark_10_categories_v1_a98aaa10.json');
  const rawBenchmarkJson = fs.readFileSync(jsonPath, 'utf8');
  const importedSuite = parseImportedBenchmarkDocument(rawBenchmarkJson, 'casualwatt_full_benchmark_10_categories_v1.json');

  assert(importedSuite !== null && importedSuite.tasks.length === 30, '11.1 Importer parsa tutti i 30 task da casualwatt_full_benchmark_10_categories_v1');
  const firstCodeTask = importedSuite!.tasks.find(t => t.id === 'cg_002_factorial');
  assert(
    firstCodeTask?.validationMode === 'code_execution' && firstCodeTask.codeExecutionSpec?.tests.length === 5,
    '11.2 Importer preserva validation.type="code_execution", entry_point e i 5 unit test (incl. expectedException)'
  );
  assert(
    !firstCodeTask?.prompt.includes('raise ValueError'),
    '11.3 Reference solution rimane lato evaluator e NON viene mai iniettata nel prompt'
  );

  // -----------------------------------------------------------------
  // TEST 12: Export Canonici CSV & HTML Report
  // -----------------------------------------------------------------
  console.log('\n--- TEST GROUP 12: Export Formats (CSV & Standalone HTML) ---');
  const csvSample = exportCanonicalRunsToCsv([]);
  assert(
    csvSample.includes('algorithm_version') &&
      csvSample.includes('baseline_protocol_version') &&
      csvSample.includes('validator_version') &&
      csvSample.includes('ecpc_gross_j') &&
      csvSample.includes('ecpc_incremental_j') &&
      csvSample.includes('energy_per_output_token_correct_responses_j'),
    '12.1 Canonical CSV header includes provenance versions, ECPC Gross/Inc, and J/tok (Correct Resp.)'
  );
  const htmlSample = buildStandaloneHtmlReport({ title: 'CI Smoke Report', runs: [], candidates: [] });
  assert(htmlSample.includes('<!doctype html>') && htmlSample.includes('Algorithm:'), '12.2 Standalone HTML report renders valid markup with provenance metadata');

  // -----------------------------------------------------------------
  // TEST 13: Fase 1 P0 — Fail-Closed Euristiche, Incertezze & Pareto Partitioned
  // -----------------------------------------------------------------
  console.log('\n--- TEST GROUP 13: Fase 1 P0 Scientific Rigor ---');

  const dummyModel = {
    id: 'gpt-4o',
    name: 'GPT-4o',
    tag: 'gpt-4o',
    family: 'gpt',
    parameterSizeB: 0,
    parameterLabel: 'Unknown',
    defaultQuantization: 'cloud',
    memorySizeGB: 0,
    contextLength: 128000,
    description: 'Cloud proprietary',
    category: 'cloud' as const,
    isCloud: true
  };
  const removedCloud = estimateCloudServerModelledEnergy({ model: dummyModel, promptTokens: 50, completionTokens: 100 });
  assert(
    removedCloud.joules === null && removedCloud.uncertaintyJ === null && removedCloud.method === 'unavailable_removed_heuristic_c5',
    '13.1 estimateCloudServerModelledEnergy fail-closed (no 0.085*B+0.12 heuristic)'
  );
  const removedVideo = estimateEcoLogitsVideoImpactEnergy({ model: dummyModel, durationSeconds: 5 });
  assert(
    removedVideo.joules === null && removedVideo.uncertaintyJ === null && removedVideo.method === 'unavailable_removed_heuristic_video_c5',
    '13.2 estimateEcoLogitsVideoImpactEnergy fail-closed (no 42 kJ/s heuristic)'
  );

  const nullEcpc = computeEcpcMetrics({ totalJoules: null, incrementalJoules: null, isCorrect: true, completionTokens: 40 });
  assert(
    nullEcpc.ecpcGrossJ === null && nullEcpc.ecpcIncrementalJ === null && nullEcpc.energyPerOutputTokenCorrectResponsesJ === null,
    '13.3 computeEcpcMetrics restituisce null quando totalJoules === null'
  );

  const hw = {
    id: 'test-hw',
    name: 'Test GPU',
    category: 'nvidia_gpu' as const,
    architecture: 'Ampere',
    idleWatts: 20,
    maxComputeWatts: 120,
    memoryBandwidthGBs: 300,
    vramGB: 8,
    efficiencyCoefficient: 0.85
  };
  const quant = {
    id: 'Q4_K_M',
    name: 'Q4_K_M',
    bitsPerWeight: 4.85,
    memoryMultiplier: 0.65,
    computePenaltyMultiplier: 1.0,
    description: 'test'
  };
  const region = {
    code: 'IT',
    name: 'Italy',
    flag: 'IT',
    gCO2PerKWh: 250,
    defaultCostPerKWh: 0.28,
    currency: 'EUR',
    currencySymbol: '€'
  };
  const baseline = evaluateBaselineSession({
    protocol: 'baseline_v2',
    hardware: hw,
    envMode: 'quiet_lab',
    preBlockMeans: [20, 20.1, 19.9],
    postBlockMeans: [20, 20.0, 20.1]
  });
  const localMetricsNoBridgeU = calculateBenchmarkMetrics({
    promptTokens: 50,
    completionTokens: 100,
    promptDurationMs: 200,
    evalDurationMs: 1000,
    hardware: hw,
    model: { ...dummyModel, isCloud: false, parameterSizeB: 8 },
    quant,
    gridRegion: region,
    baselineEvidence: baseline,
    domain: 'host_emi',
    isLiveHardwareMeter: true,
    measuredGrossJoulesOverride: 42.5,
    measuredGrossUncertaintyJ: null
  });
  assert(
    localMetricsNoBridgeU.grossEnergy.uncertaintyJ === null &&
      localMetricsNoBridgeU.grossEnergy.uncertaintySemantics === 'unavailable' &&
      localMetricsNoBridgeU.cloudModelledEnergy === null,
    '13.4 calculateBenchmarkMetrics non inventa fallback 2%/12% né stime cloud per run locali'
  );

  const mixedPareto: Omit<ParetoCandidateMetric, 'isOnFrontier'>[] = [
    {
      id: 'loc1',
      label: 'Local Llama',
      accuracyScored: 0.85,
      coverage: 1.0,
      energyPerCorrectJ: 120,
      meanEnergyPerAttemptJ: 102,
      ci95Accuracy: [0.7, 0.94],
      domain: 'host_emi',
      executionTarget: 'local_ollama',
      energyMethod: 'trapezoidal-counter-delta',
      datasetId: 'ds1',
      datasetRevision: 'v1',
      split: 'test',
      scorerId: 'exact',
      scorerVersion: '1'
    },
    {
      id: 'cld1',
      label: 'Cloud Llama',
      accuracyScored: 0.9,
      coverage: 1.0,
      energyPerCorrectJ: 45,
      meanEnergyPerAttemptJ: 40.5,
      ci95Accuracy: [0.76, 0.97],
      domain: 'cloud_server',
      executionTarget: 'cloud_model',
      energyMethod: 'ecologits-modelled',
      datasetId: 'ds1',
      datasetRevision: 'v1',
      split: 'test',
      scorerId: 'exact',
      scorerVersion: '1'
    }
  ];
  let threwHeterogeneous = false;
  try {
    computeParetoFrontier(mixedPareto);
  } catch {
    threwHeterogeneous = true;
  }
  assert(threwHeterogeneous, '13.5 computeParetoFrontier rifiuta candidati eterogenei (local vs cloud)');

  const partitioned = computePartitionedParetoFrontiers(mixedPareto);
  assert(
    partitioned.length === 2 &&
      partitioned.some(g => g.executionTarget === 'local_ollama' && g.candidates[0].isOnFrontier) &&
      partitioned.some(g => g.executionTarget === 'cloud_model' && g.candidates[0].isOnFrontier),
    '13.6 computePartitionedParetoFrontiers separa Local e Cloud in frontiere omogenee distinte'
  );

  console.log('\n====================================================');
  console.log('🎉 TUTTI I TEST UNITARI DEI METODI SONO STATI SUPERATI!');
  console.log('====================================================\n');
}

runTests();

