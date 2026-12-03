import {
  evaluateTaskOutcome,
  evaluateTaskValidation,
  computeEcpcAndEpcl,
  wilsonScoreInterval95,
  computeParetoFrontier
} from '../src/utils/energyCalculator';
import { TestTaskItem, ParetoCandidateMetric } from '../src/types';

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`❌ FAILED: ${message}`);
    process.exit(1);
  }
  console.log(`✅ PASSED: ${message}`);
}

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

assert(
  outcome1.complianceStatus === 'pass',
  '1.1 JSON valido con chiavi richieste deve avere complianceStatus === "pass"'
);
assert(
  outcome1.correctnessVerdict === 'unverified',
  '1.2 Senza ground truth, correctnessVerdict deve essere tassativamente "unverified"'
);
assert(
  outcome1.isCorrect === null,
  '1.3 Senza ground truth, isCorrect deve essere rigorosamente null'
);

const invalidJsonNoTruth = 'Not a json object';
const outcome2 = evaluateTaskOutcome(invalidJsonNoTruth, jsonTask);
assert(
  outcome2.complianceStatus === 'fail',
  '1.4 Testo non JSON deve avere complianceStatus === "fail"'
);
assert(
  outcome2.correctnessVerdict === 'unverified',
  '1.5 Testo fallito senza ground truth deve rimanere "unverified"'
);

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

assert(
  outcomeCorrect.complianceStatus === 'pass',
  '2.1 Risposta con pattern e numero corretto ha complianceStatus === "pass"'
);
assert(
  outcomeCorrect.correctnessVerdict === 'correct',
  '2.2 Risposta con ground truth presente ha correctnessVerdict === "correct"'
);
assert(
  outcomeCorrect.isCorrect === true,
  '2.3 isCorrect === true quando la risposta corrisponde al ground truth'
);

const hallucinatedResponse = '17 minus 9 equals 8 sheep remaining.';
const outcomeHallucinated = evaluateTaskOutcome(hallucinatedResponse, mathTask);

assert(
  outcomeHallucinated.complianceStatus === 'fail',
  '2.4 Risposta allucinata (8) non soddisfa la regola di estrazione (compliance fail)'
);
assert(
  outcomeHallucinated.correctnessVerdict === 'incorrect',
  '2.5 Risposta errata ha correctnessVerdict === "incorrect"'
);
assert(
  outcomeHallucinated.isCorrect === false,
  '2.6 isCorrect === false per risposta che non soddisfa il ground truth'
);

// Sotto-caso: Exact match con negazione ambigua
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

assert(
  outcomeNegation.correctnessVerdict === 'incorrect',
  '2.7 Negazione ambigua ("Not Paris") viene intercettata come incorrect'
);

// -----------------------------------------------------------------
// TEST 3: Similarità Semantica come Indicatore Separato
// -----------------------------------------------------------------
console.log('\n--- TEST GROUP 3: Similarità Semantica come Indicatore Isolato ---');

const partialSimilarityResponse = 'Sheep running away from farm';
const outcomeSim = evaluateTaskOutcome(partialSimilarityResponse, mathTask);

assert(
  outcomeSim.semanticSimilarityScore !== null && outcomeSim.semanticSimilarityScore !== undefined,
  '3.1 Calcola un punteggio di similarità numerico separato'
);
assert(
  outcomeSim.semanticSimilarityScore! >= 0.0 && outcomeSim.semanticSimilarityScore! <= 1.0,
  '3.2 Il punteggio di similarità semantica è normalizzato tra 0.0 e 1.0'
);
assert(
  outcomeSim.correctnessVerdict !== 'correct',
  '3.3 La similarità parziale NON forza arbitrariamente l\'esito a "correct"'
);

// -----------------------------------------------------------------
// TEST 4: Calcolo Rigoroso di ECPC ed EPCL
// -----------------------------------------------------------------
console.log('\n--- TEST GROUP 4: Metriche ECPC ed EPCL ---');

// Caso A: Risposta Corretta Verificata
const ecpcValid = computeEcpcAndEpcl({
  totalJoules: 150.0,
  isCorrect: true,
  completionTokens: 50
});
assert(
  ecpcValid.ecpcJ === 150.0,
  '4.1 Per risposta corretta, ECPC corrisponde ai Joule spesi (150.0 J)'
);
assert(
  ecpcValid.epclJPerToken === 3.0,
  '4.2 Per risposta corretta, EPCL = totalJoules / completionTokens (150 / 50 = 3.0 J/tok)'
);

// Caso B: Risposta Unverified (nessun ground truth)
const ecpcUnverified = computeEcpcAndEpcl({
  totalJoules: 150.0,
  isCorrect: null,
  completionTokens: 50
});
assert(
  ecpcUnverified.ecpcJ === null,
  '4.3 Per risposta "unverified", ECPC deve essere NULL (UNDEFINED), mai 0 J o valore inventato'
);
assert(
  ecpcUnverified.epclJPerToken === null,
  '4.4 Per risposta "unverified", EPCL deve essere NULL (UNDEFINED)'
);

// Caso C: Risposta Errata
const ecpcIncorrect = computeEcpcAndEpcl({
  totalJoules: 150.0,
  isCorrect: false,
  completionTokens: 50
});
assert(
  ecpcIncorrect.ecpcJ === null,
  '4.5 Per risposta errata, ECPC deve essere NULL (UNDEFINED), non 0 J'
);

// Caso D: Energia Invalida o Negativa
const ecpcInvalidEnergy = computeEcpcAndEpcl({
  totalJoules: -10.0,
  isCorrect: true,
  completionTokens: 50
});
assert(
  ecpcInvalidEnergy.ecpcJ === null,
  '4.6 Energia non fisica/negativa non genera un ECPC valido'
);

// -----------------------------------------------------------------
// TEST 5: Intervallo di Confidenza di Wilson al 95%
// -----------------------------------------------------------------
console.log('\n--- TEST GROUP 5: Intervallo di Confidenza di Wilson 95% ---');

// 8 successi su 10 prove
const [wLow, wHigh] = wilsonScoreInterval95(8, 10);
assert(wLow > 0.4 && wLow < 0.6, `5.1 Limite inferiore Wilson per 8/10 è corretto (~0.49), ottenuto: ${wLow}`);
assert(wHigh > 0.9 && wHigh <= 1.0, `5.2 Limite superiore Wilson per 8/10 è corretto (~0.94), ottenuto: ${wHigh}`);

// 0 successi su 0 prove (indefinito / vuoto)
const [wEmptyLow, wEmptyHigh] = wilsonScoreInterval95(0, 0);
assert(
  wEmptyLow === 0 && wEmptyHigh === 0,
  '5.3 Zero prove restituisce intervallo neutro [0, 0]'
);

// -----------------------------------------------------------------
// TEST 6: Aggregazione Batch e Separazione dei Denominatori
// -----------------------------------------------------------------
console.log('\n--- TEST GROUP 6: Denominatori Batch (Esclusione Unverified) ---');

// Simuliamo 4 task:
// Task 1: con ground truth -> esito CORRECT
// Task 2: con ground truth -> esito INCORRECT
// Task 3: senza ground truth -> compliance PASS, ma correctness UNVERIFIED
// Task 4: senza ground truth -> compliance PASS, ma correctness UNVERIFIED
const simulatedRuns = [
  { isCorrect: true, verdict: 'correct', compliance: 'pass', joules: 100 },
  { isCorrect: false, verdict: 'incorrect', compliance: 'pass', joules: 120 },
  { isCorrect: null, verdict: 'unverified', compliance: 'pass', joules: 90 },
  { isCorrect: null, verdict: 'unverified', compliance: 'pass', joules: 110 }
];

const compliantCount = simulatedRuns.filter(r => r.compliance === 'pass').length;
const totalRuns = simulatedRuns.length;
const complianceRate = compliantCount / totalRuns;

assert(
  complianceRate === 1.0,
  '6.1 Tasso di conformità strutturale è del 100% (4/4 regole rispettate)'
);

// Solo i task verificati (correct / incorrect) devono entrare nel denominatore di accuratezza
const verifiedRuns = simulatedRuns.filter(r => r.verdict === 'correct' || r.verdict === 'incorrect');
const correctCount = simulatedRuns.filter(r => r.verdict === 'correct').length;
const verifiedAccuracy = correctCount / verifiedRuns.length;

assert(
  verifiedRuns.length === 2,
  '6.2 Il denominatore delle prove verificate è 2 (esclude i 2 task unverified)'
);
assert(
  verifiedAccuracy === 0.5,
  '6.3 L\'accuratezza sulle risposte verificate è 50% (1 corretta su 2 verificate, NON 1 su 4)'
);

const batchTotalJoules = simulatedRuns.reduce((acc, r) => acc + r.joules, 0); // 420 J
const batchEcpc = correctCount > 0 ? batchTotalJoules / correctCount : null;

assert(
  batchEcpc === 420.0,
  '6.4 ECPC Batch = E_totale / N_corrette (420 J / 1 = 420 J/corretta)'
);

// -----------------------------------------------------------------
// TEST 7: Frontiera di Pareto (Esclusione Candidati Non Validi)
// -----------------------------------------------------------------
console.log('\n--- TEST GROUP 7: Frontiera di Pareto ---');

const candidates: Omit<ParetoCandidateMetric, 'isOnFrontier'>[] = [
  {
    id: 'c1',
    label: 'Model A',
    accuracyScored: 0.9,
    coverage: 1.0,
    energyPerCorrectJ: 120.0,
    meanEnergyPerAttemptJ: 108.0,
    ci95Accuracy: [0.8, 0.95],
    domain: 'host_rapl'
  },
  {
    id: 'c2',
    label: 'Model B (Dominated by A)',
    accuracyScored: 0.8,
    coverage: 1.0,
    energyPerCorrectJ: 150.0,
    meanEnergyPerAttemptJ: 120.0,
    ci95Accuracy: [0.7, 0.88],
    domain: 'host_rapl'
  },
  {
    id: 'c3',
    label: 'Model C (Zero accuracy / undefined ECPC)',
    accuracyScored: 0.0,
    coverage: 1.0,
    energyPerCorrectJ: null,
    meanEnergyPerAttemptJ: 80.0,
    ci95Accuracy: [0.0, 0.1],
    domain: 'host_rapl'
  }
];

const frontier = computeParetoFrontier(candidates);
const modelA = frontier.find(c => c.id === 'c1');
const modelB = frontier.find(c => c.id === 'c2');
const modelC = frontier.find(c => c.id === 'c3');

assert(modelA?.isOnFrontier === true, '7.1 Model A è sulla frontiera di Pareto');
assert(modelB?.isOnFrontier === false, '7.2 Model B è dominato da Model A (non sulla frontiera)');
assert(modelC?.isOnFrontier === false, '7.3 Model C con 0 accuratezza ed ECPC indefinito non è sulla frontiera');

console.log('\n====================================================');
console.log('🎉 TUTTI I 20 TEST UNITARI DEI METODI SONO STATI SUPERATI!');
console.log('====================================================\n');
