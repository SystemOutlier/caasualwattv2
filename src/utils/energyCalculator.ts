import {
  HardwareProfile,
  OllamaModelInfo,
  QuantizationLevel,
  CarbonGridRegion,
  BenchmarkMetrics,
  BenchmarkResult,
  EnergyEquivalencies,
  BaselineProtocolId,
  BaselineSessionEvidence,
  BaselineBlock,
  EnergyDomain,
  QualityStatus,
  QualityBadge3,
  RawQualityStatus,
  ParetoCandidateMetric,
  ExecutionEnvironmentMode,
  TestTaskItem,
  TypedEnergyEstimand
} from '../types';

/**
 * Deterministic 5 -> 3 Quality Gate mapping matching Python `map_raw_status_to_ui_badge()`.
 * Always keeps the original 5-state `raw_status` alongside the 3-state UI badge.
 */
export function mapRawStatusToUiBadge(rawStatus: RawQualityStatus): QualityBadge3 {
  if (rawStatus === 'VALID') return 'VALID';
  if (rawStatus === 'UNAVAILABLE') return 'UNAVAILABLE';
  return 'UNCERTAIN';
}

export function normalizeRawQualityStatus(value: unknown): RawQualityStatus {
  const upper = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (
    upper === 'VALID' ||
    upper === 'QUALIFIED' ||
    upper === 'INCONCLUSIVE' ||
    upper === 'INVALID' ||
    upper === 'UNAVAILABLE'
  ) {
    return upper;
  }
  if (upper === 'UNCERTAIN') return 'INCONCLUSIVE';
  return 'QUALIFIED';
}

/**
 * Evaluates a model output against a declarative TestTaskItem rule.
 */
export type StructuralComplianceStatus = 'pass' | 'fail' | 'not_evaluated';
export type CorrectnessVerdict = 'correct' | 'incorrect' | 'indeterminate' | 'unverified';

export interface DetailedEvaluationResult {
  complianceStatus: StructuralComplianceStatus;
  complianceReason: string;
  correctnessVerdict: CorrectnessVerdict;
  correctnessReason: string;
  isCorrect: boolean | null;
  semanticSimilarityScore?: number | null;
  posteriorMae?: number | null;
  posteriorRmse?: number | null;
  topStateMatch?: boolean | null;
  distributionValid?: boolean | null;
  testsPassed?: number;
  testsTotal?: number;
}

export interface CodeSandboxResponse {
  executed: boolean;
  indeterminate: boolean;
  passed: boolean;
  passedCount: number;
  totalCount: number;
  details: Array<{ index: number; passed: boolean; error?: string }>;
  error?: string | null;
}

function extractJsonSlice(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*\r?\n?([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const objIdx = candidate.indexOf('{');
  const arrIdx = candidate.indexOf('[');
  if (objIdx === -1 && arrIdx === -1) return candidate;

  const isArrFirst = arrIdx !== -1 && (objIdx === -1 || arrIdx < objIdx);
  if (isArrFirst) {
    const endArr = candidate.lastIndexOf(']');
    return endArr > arrIdx ? candidate.slice(arrIdx, endArr + 1) : candidate;
  }
  const endObj = candidate.lastIndexOf('}');
  return endObj > objIdx ? candidate.slice(objIdx, endObj + 1) : candidate;
}

function deepJsonCompare(
  actual: unknown,
  expected: unknown,
  options: { ignoreObjectKeyOrder: boolean; numericAbsTol: number },
  pathPrefix = '$'
): { equal: boolean; reason?: string } {
  if (expected === null || actual === null) {
    return actual === expected
      ? { equal: true }
      : { equal: false, reason: `Mismatch at ${pathPrefix}: expected ${String(expected)}, got ${String(actual)}` };
  }
  if (typeof expected === 'number') {
    if (typeof actual !== 'number' || !Number.isFinite(actual)) {
      return { equal: false, reason: `Type mismatch at ${pathPrefix}: expected number ${expected}, got ${typeof actual}` };
    }
    if (Math.abs(actual - expected) <= options.numericAbsTol) {
      return { equal: true };
    }
    return { equal: false, reason: `Numeric mismatch at ${pathPrefix}: expected ${expected}, got ${actual}` };
  }
  if (typeof expected === 'boolean' || typeof expected === 'string') {
    if (typeof actual !== typeof expected || actual !== expected) {
      return {
        equal: false,
        reason: `Mismatch at ${pathPrefix}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
      };
    }
    return { equal: true };
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) {
      return { equal: false, reason: `Type mismatch at ${pathPrefix}: expected array` };
    }
    if (actual.length !== expected.length) {
      return { equal: false, reason: `Array length mismatch at ${pathPrefix}: expected ${expected.length}, got ${actual.length}` };
    }
    for (let i = 0; i < expected.length; i++) {
      const sub = deepJsonCompare(actual[i], expected[i], options, `${pathPrefix}[${i}]`);
      if (!sub.equal) return sub;
    }
    return { equal: true };
  }
  if (typeof expected === 'object') {
    if (typeof actual !== 'object' || Array.isArray(actual)) {
      return { equal: false, reason: `Type mismatch at ${pathPrefix}: expected object` };
    }
    const expObj = expected as Record<string, unknown>;
    const actObj = actual as Record<string, unknown>;
    const expKeys = Object.keys(expObj);
    const actKeys = Object.keys(actObj);
    const missing = expKeys.filter(k => !(k in actObj));
    const extra = actKeys.filter(k => !(k in expObj));
    if (missing.length > 0 || extra.length > 0) {
      return {
        equal: false,
        reason: `Key mismatch at ${pathPrefix}: missing=[${missing.join(', ')}], extra=[${extra.join(', ')}]`
      };
    }
    if (!options.ignoreObjectKeyOrder) {
      for (let i = 0; i < expKeys.length; i++) {
        if (expKeys[i] !== actKeys[i]) {
          return { equal: false, reason: `Key order mismatch at ${pathPrefix}: expected [${expKeys.join(', ')}]` };
        }
      }
    }
    for (const key of expKeys) {
      const sub = deepJsonCompare(actObj[key], expObj[key], options, `${pathPrefix}.${key}`);
      if (!sub.equal) return sub;
    }
    return { equal: true };
  }
  return { equal: actual === expected };
}

function extractSingleScalarNumber(raw: string): number | null {
  let s = raw.trim().replace(/^`|`$/g, '').trim();
  if (!s) return null;
  // Strip common trailing/leading scalar unit labels when the response is a single number
  s = s
    .replace(/^(?:EUR|€|\$)\s*/i, '')
    .replace(/\s*(?:EUR|euro|€|\$|%|kg|bit|bits|volts?|watts?)$/i, '')
    .trim();

  // Handle European formatting like "1.250,50" or "8,20" cleanly without breaking "1,250.50"
  if (/^[+-]?\d{1,3}(?:\.\d{3})+,\d+$/.test(s)) {
    s = s.replace(/\./g, '').replace(',', '.');
  } else if (/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(s)) {
    s = s.replace(/,/g, '');
  } else if (/^[+-]?\d+,\d+$/.test(s)) {
    s = s.replace(',', '.');
  } else if (/^[+-]?\d{1,3}\.\d{3}$/.test(s)) {
    // Disambiguate e.g. "1.000" -> if exact 3 decimals after dot could be thousands separator only if no trailing decimals, keep float unless needed; actually Python/math prompts write 1210 or 1.210
    // Keep standard float parsing unless comma exists to preserve 0.001 accuracy
  }

  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) {
    return null;
  }
  const num = Number(s);
  return Number.isFinite(num) ? num : null;
}

function applyPredeclaredNormalization(
  raw: string,
  steps: Array<'trim' | 'casefold' | 'collapse_whitespace' | 'line_endings'>
): string {
  let out = raw;
  if (steps.includes('line_endings')) {
    out = out.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  }
  if (steps.includes('trim')) {
    out = out.trim();
  }
  if (steps.includes('collapse_whitespace')) {
    out = out.replace(/\s+/g, ' ');
  }
  if (steps.includes('casefold')) {
    out = out.toLowerCase();
  }
  return out;
}

export function evaluateTaskValidation(
  text: string,
  task: TestTaskItem
): { passed: boolean; reason: string } {
  const outcome = evaluateTaskOutcome(text, task);
  return {
    passed: outcome.complianceStatus === 'pass',
    reason: outcome.complianceReason
  };
}

export function evaluateTaskOutcome(
  text: string,
  task: TestTaskItem,
  expectedGroundTruth?: string
): DetailedEvaluationResult {
  const rawText = text ?? '';
  const trimmed = rawText.trim();
  if (!trimmed) {
    return {
      complianceStatus: 'fail',
      complianceReason: 'Empty response output',
      correctnessVerdict: 'unverified',
      correctnessReason: 'Empty response cannot be verified',
      isCorrect: null,
      semanticSimilarityScore: 0
    };
  }

  // Deterministic Mode: numeric
  if (task.validationMode === 'numeric') {
    const spec = task.numericSpec;
    const expected = spec?.expected ?? Number(task.expectedGroundTruth ?? expectedGroundTruth);
    if (!Number.isFinite(expected)) {
      return {
        complianceStatus: 'not_evaluated',
        complianceReason: 'No finite numeric target specified',
        correctnessVerdict: 'unverified',
        correctnessReason: 'Missing finite numeric reference',
        isCorrect: null,
        semanticSimilarityScore: null
      };
    }
    const actual = extractSingleScalarNumber(trimmed);
    if (actual === null) {
      return {
        complianceStatus: 'fail',
        complianceReason: `Expected a finite numeric scalar (target ${expected}), got "${trimmed.slice(0, 48)}"`,
        correctnessVerdict: 'incorrect',
        correctnessReason: `Output is not a valid finite numeric scalar for expected ${expected}`,
        isCorrect: false,
        semanticSimilarityScore: 0
      };
    }
    const absTol = spec?.absoluteTolerance ?? 1e-6;
    const relTol = spec?.relativeTolerance ?? 0;
    const absErr = Math.abs(actual - expected);
    const relOk = expected !== 0 ? absErr / Math.abs(expected) <= relTol : absErr === 0;
    const ok = absErr <= absTol || relOk;
    return {
      complianceStatus: 'pass',
      complianceReason: `Parsed finite numeric scalar: ${actual}`,
      correctnessVerdict: ok ? 'correct' : 'incorrect',
      correctnessReason: ok
        ? `Numeric match ${actual} ≈ ${expected} (|err|=${absErr.toExponential(2)})`
        : `Numeric mismatch: expected ${expected} (±${absTol}), got ${actual}`,
      isCorrect: ok,
      semanticSimilarityScore: ok ? 1 : 0
    };
  }

  // Deterministic Mode: json_exact
  if (task.validationMode === 'json_exact') {
    const expected = task.jsonExactSpec?.expected !== undefined ? task.jsonExactSpec.expected : task.expectedOutput;
    const jsonSlice = extractJsonSlice(trimmed);
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonSlice);
    } catch {
      return {
        complianceStatus: 'fail',
        complianceReason: 'Output is not valid JSON',
        correctnessVerdict: expected !== undefined ? 'incorrect' : 'unverified',
        correctnessReason: expected !== undefined ? 'Invalid JSON fails json_exact contract' : 'Invalid JSON',
        isCorrect: expected !== undefined ? false : null,
        semanticSimilarityScore: 0
      };
    }
    if (expected === undefined) {
      return {
        complianceStatus: 'pass',
        complianceReason: 'Valid JSON parsed (no expected object provided)',
        correctnessVerdict: 'unverified',
        correctnessReason: 'No ground truth JSON target specified',
        isCorrect: null,
        semanticSimilarityScore: null
      };
    }
    const cmp = deepJsonCompare(parsed, expected, {
      ignoreObjectKeyOrder: task.jsonExactSpec?.ignoreObjectKeyOrder !== false,
      numericAbsTol: task.jsonExactSpec?.numericAbsoluteTolerance ?? 1e-6
    });
    return {
      complianceStatus: cmp.equal ? 'pass' : 'fail',
      complianceReason: cmp.equal ? 'Valid JSON matching exact schema and types' : (cmp.reason || 'JSON value/type mismatch'),
      correctnessVerdict: cmp.equal ? 'correct' : 'incorrect',
      correctnessReason: cmp.equal ? 'Exact JSON types and values verified' : (cmp.reason || 'JSON output differs from ground truth'),
      isCorrect: cmp.equal,
      semanticSimilarityScore: cmp.equal ? 1 : 0
    };
  }

  // Deterministic Mode: exact_normalized
  if (task.validationMode === 'exact_normalized') {
    const steps = task.exactNormalizedSpec?.normalization || ['trim', 'collapse_whitespace'];
    const expectedRaw = task.exactNormalizedSpec?.expected ?? task.expectedGroundTruth ?? expectedGroundTruth ?? '';
    if (!expectedRaw) {
      return {
        complianceStatus: 'not_evaluated',
        complianceReason: 'No exact_normalized target specified',
        correctnessVerdict: 'unverified',
        correctnessReason: 'No ground truth string specified',
        isCorrect: null,
        semanticSimilarityScore: null
      };
    }
    const normActual = applyPredeclaredNormalization(rawText, steps);
    const normExpected = applyPredeclaredNormalization(expectedRaw, steps);
    const ok = normActual === normExpected;
    return {
      complianceStatus: ok ? 'pass' : 'fail',
      complianceReason: ok
        ? `Matched after predeclared normalization [${steps.join(', ')}]`
        : `Normalized mismatch: expected "${normExpected}", got "${normActual.slice(0, 60)}"`,
      correctnessVerdict: ok ? 'correct' : 'incorrect',
      correctnessReason: ok
        ? `Exact normalized match "${normExpected}"`
        : `Normalized string "${normActual.slice(0, 60)}" != "${normExpected}"`,
      isCorrect: ok,
      semanticSimilarityScore: ok ? 1 : 0
    };
  }

  // Deterministic Mode: exact (no implicit normalization)
  if (task.validationMode === 'exact') {
    const expectedRaw = task.expectedExact ?? task.expectedGroundTruth ?? expectedGroundTruth ?? '';
    if (!expectedRaw) {
      return {
        complianceStatus: 'not_evaluated',
        complianceReason: 'No exact target specified',
        correctnessVerdict: 'unverified',
        correctnessReason: 'No exact ground truth specified',
        isCorrect: null,
        semanticSimilarityScore: null
      };
    }
    const ok = rawText === expectedRaw;
    return {
      complianceStatus: ok ? 'pass' : 'fail',
      complianceReason: ok ? `Strict exact match "${expectedRaw}"` : `Expected strict exact "${expectedRaw}", got "${rawText.slice(0, 60)}"`,
      correctnessVerdict: ok ? 'correct' : 'incorrect',
      correctnessReason: ok ? `Exact match "${expectedRaw}"` : `Strict equality check failed against "${expectedRaw}"`,
      isCorrect: ok,
      semanticSimilarityScore: ok ? 1 : 0
    };
  }

  // Deterministic Mode: bayesian_distribution
  if (task.validationMode === 'bayesian_distribution' && task.bayesianSpec) {
    const spec = task.bayesianSpec;
    const jsonSlice = extractJsonSlice(trimmed);
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonSlice);
    } catch {
      return {
        complianceStatus: 'fail',
        complianceReason: 'Bayesian output is not valid JSON',
        correctnessVerdict: 'incorrect',
        correctnessReason: 'Output must be a valid JSON probability distribution object',
        isCorrect: false,
        distributionValid: false,
        topStateMatch: false,
        posteriorMae: null,
        posteriorRmse: null,
        semanticSimilarityScore: 0
      };
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        complianceStatus: 'fail',
        complianceReason: 'Bayesian output must be a JSON object mapping states to probabilities',
        correctnessVerdict: 'incorrect',
        correctnessReason: 'Parsed JSON is not a state-probability map',
        isCorrect: false,
        distributionValid: false,
        topStateMatch: false,
        posteriorMae: null,
        posteriorRmse: null,
        semanticSimilarityScore: 0
      };
    }

    const predObj = parsed as Record<string, unknown>;
    const missingStates = spec.states.filter(st => typeof predObj[st] !== 'number' || !Number.isFinite(predObj[st] as number));
    if (missingStates.length > 0) {
      return {
        complianceStatus: 'fail',
        complianceReason: `Missing or non-numeric states: ${missingStates.join(', ')}`,
        correctnessVerdict: 'incorrect',
        correctnessReason: `Distribution missing required states [${missingStates.join(', ')}]`,
        isCorrect: false,
        distributionValid: false,
        topStateMatch: false,
        posteriorMae: null,
        posteriorRmse: null,
        semanticSimilarityScore: 0
      };
    }

    const probs = spec.states.map(st => Number(predObj[st]));
    const nonNegative = probs.every(p => p >= 0 && p <= 1);
    const sum = probs.reduce((a, b) => a + b, 0);
    const distributionValid = nonNegative && Math.abs(sum - 1.0) <= 0.02;

    let absErrSum = 0;
    let sqErrSum = 0;
    let maxErr = 0;
    let predTopState = spec.states[0];
    let predTopVal = -1;
    let expTopState = spec.states[0];
    let expTopVal = -1;

    for (const st of spec.states) {
      const pPred = Number(predObj[st]);
      const pExp = Number(spec.expectedProbabilities[st] ?? 0);
      const err = Math.abs(pPred - pExp);
      absErrSum += err;
      sqErrSum += err * err;
      if (err > maxErr) maxErr = err;
      if (pPred > predTopVal) {
        predTopVal = pPred;
        predTopState = st;
      }
      if (pExp > expTopVal) {
        expTopVal = pExp;
        expTopState = st;
      }
    }

    const n = Math.max(1, spec.states.length);
    const posteriorMae = Number((absErrSum / n).toFixed(6));
    const posteriorRmse = Number(Math.sqrt(sqErrSum / n).toFixed(6));
    const topStateMatch = predTopState === expTopState;
    const tol = spec.tolerance ?? 0.0001;
    const ok = distributionValid && maxErr <= tol;

    return {
      complianceStatus: distributionValid ? 'pass' : 'fail',
      complianceReason: distributionValid
        ? `Valid probability distribution over ${spec.variable} (sum=${sum.toFixed(4)})`
        : `Invalid probability sum (${sum.toFixed(4)} != 1.0) or out-of-range values`,
      correctnessVerdict: ok ? 'correct' : 'incorrect',
      correctnessReason: ok
        ? `Posterior matches within ±${tol} (MAE=${posteriorMae}, RMSE=${posteriorRmse}, Top=${predTopState})`
        : `Posterior error max=${maxErr.toFixed(4)} > tol=${tol} (MAE=${posteriorMae}, RMSE=${posteriorRmse}, Top=${predTopState}/${expTopState})`,
      isCorrect: ok,
      posteriorMae,
      posteriorRmse,
      topStateMatch,
      distributionValid,
      semanticSimilarityScore: ok ? 1 : Number(Math.max(0, 1 - posteriorMae).toFixed(2))
    };
  }

  // Deterministic Mode: code_execution (sync fallback checks syntax/signature only and marks indeterminate)
  if (task.validationMode === 'code_execution') {
    const entry = task.codeExecutionSpec?.entryPoint || '';
    const hasDef = entry ? new RegExp(`def\\s+${entry}\\s*\\(`).test(trimmed) : /def\s+[A-Za-z_]\w*\s*\(/.test(trimmed);
    return {
      complianceStatus: hasDef ? 'pass' : 'fail',
      complianceReason: hasDef
        ? `Python signature def ${entry || '...'} present (requires sandbox execution)`
        : `Missing required function definition def ${entry}(...)`,
      correctnessVerdict: hasDef ? 'indeterminate' : 'incorrect',
      correctnessReason: hasDef
        ? 'Unit tests not yet executed in Python sandbox; use evaluateTaskOutcomeAsync'
        : `Function ${entry} not found in output`,
      isCorrect: hasDef ? null : false,
      semanticSimilarityScore: null
    };
  }

  // Legacy & General Modes: non_empty, substring, regex, json_keys, exact_match
  let complianceStatus: StructuralComplianceStatus = 'pass';
  let complianceReason = 'Passed structural validation';
  let parsedJsonCandidate: Record<string, unknown> | null = null;

  switch (task.validationMode) {
    case 'non_empty': {
      const minLen = task.minLength ?? 20;
      const ok = trimmed.length >= minLen;
      complianceStatus = ok ? 'pass' : 'fail';
      complianceReason = ok ? `Length ${trimmed.length} >= ${minLen}` : `Length ${trimmed.length} < ${minLen}`;
      break;
    }
    case 'substring': {
      const needle = (task.expectedSubstring || '').trim();
      if (needle) {
        const ok = trimmed.toLowerCase().includes(needle.toLowerCase());
        complianceStatus = ok ? 'pass' : 'fail';
        complianceReason = ok ? `Contains "${needle}"` : `Missing expected substring "${needle}"`;
      } else {
        complianceStatus = 'not_evaluated';
        complianceReason = 'No substring constraint specified';
      }
      break;
    }
    case 'regex': {
      const pat = (task.regexPattern || '').trim();
      const flags = task.regexFlags !== undefined ? task.regexFlags : 'i';
      if (pat) {
        try {
          const rx = new RegExp(pat, flags);
          const ok = rx.test(trimmed);
          complianceStatus = ok ? 'pass' : 'fail';
          complianceReason = ok ? `Matched /${pat}/${flags}` : `Did not match /${pat}/${flags}`;
        } catch {
          complianceStatus = 'fail';
          complianceReason = `Invalid regex pattern: ${pat}`;
        }
      } else {
        complianceStatus = 'not_evaluated';
        complianceReason = 'No regex pattern specified';
      }
      break;
    }
    case 'json_keys': {
      const keys = task.requiredJsonKeys || [];
      if (keys.length > 0) {
        const jsonSlice = extractJsonSlice(trimmed);
        try {
          const parsed = JSON.parse(jsonSlice);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            complianceStatus = 'fail';
            complianceReason = 'Parsed JSON is not an object';
          } else {
            parsedJsonCandidate = parsed as Record<string, unknown>;
            const missing = keys.filter((k) => !(k in parsed));
            if (missing.length > 0) {
              complianceStatus = 'fail';
              complianceReason = `Missing JSON keys: ${missing.join(', ')}`;
            } else {
              complianceStatus = 'pass';
              complianceReason = `Valid JSON with keys [${keys.join(', ')}]`;
            }
          }
        } catch {
          complianceStatus = 'fail';
          complianceReason = 'Output is not valid JSON';
        }
      } else {
        complianceStatus = 'not_evaluated';
        complianceReason = 'No JSON keys specified';
      }
      break;
    }
    case 'exact_match': {
      const expected = (task.expectedExact || expectedGroundTruth || '').trim();
      if (expected) {
        const ok = trimmed.toLowerCase() === expected.toLowerCase();
        complianceStatus = ok ? 'pass' : 'fail';
        complianceReason = ok ? `Exact match "${expected}"` : `Expected exact "${expected}"`;
      } else {
        complianceStatus = 'not_evaluated';
        complianceReason = 'No exact target specified';
      }
      break;
    }
    default:
      complianceStatus = 'not_evaluated';
      complianceReason = 'No structural rule applied';
      break;
  }

  // 2. Factual Correctness Check
  let correctnessVerdict: CorrectnessVerdict = 'unverified';
  let correctnessReason = 'No ground truth reference provided to verify factual correctness';
  let isCorrect: boolean | null = null;

  // Support json_keys paired with structured expectedOutput object
  if (
    task.validationMode === 'json_keys' &&
    task.expectedOutput &&
    typeof task.expectedOutput === 'object'
  ) {
    if (complianceStatus === 'fail' || !parsedJsonCandidate) {
      correctnessVerdict = 'incorrect';
      correctnessReason = complianceReason;
      isCorrect = false;
    } else {
      const expRecord = task.expectedOutput as Record<string, unknown>;
      const mismatches: string[] = [];
      for (const [k, expVal] of Object.entries(expRecord)) {
        const cmp = deepJsonCompare(parsedJsonCandidate[k], expVal, {
          ignoreObjectKeyOrder: true,
          numericAbsTol: 1e-6
        }, `$.${k}`);
        if (!cmp.equal) mismatches.push(cmp.reason || k);
      }
      if (mismatches.length === 0) {
        correctnessVerdict = 'correct';
        correctnessReason = 'JSON keys and ground truth values verified';
        isCorrect = true;
      } else {
        correctnessVerdict = 'incorrect';
        correctnessReason = mismatches[0];
        isCorrect = false;
      }
    }
  } else {
    const targetTruth = (task.expectedGroundTruth || task.expectedExact || expectedGroundTruth || '').trim();
    if (targetTruth) {
      const normText = trimmed.toLowerCase();
      const normTruth = targetTruth.toLowerCase();
      const isExact = normText === normTruth;

      const ambiguousNegation =
        (normText.includes('not ') || normText.includes('non ') || normText.includes('mai ') || normText.includes('never ')) &&
        !normTruth.includes('not') &&
        !normTruth.includes('non');

      const ruleFailed = complianceStatus === 'fail';

      if (ruleFailed) {
        correctnessVerdict = 'incorrect';
        correctnessReason = `Failed validation constraints for ground truth "${targetTruth}"`;
        isCorrect = false;
      } else if (ambiguousNegation) {
        correctnessVerdict = 'incorrect';
        correctnessReason = `Ambiguous negation detected contradictory to ground truth "${targetTruth}"`;
        isCorrect = false;
      } else if (isExact) {
        correctnessVerdict = 'correct';
        correctnessReason = `Exact match against ground truth "${targetTruth}"`;
        isCorrect = true;
      } else {
        const escaped = targetTruth.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const wordMatch = new RegExp(`(?:\\b|^)${escaped}(?:\\b|$)`, 'i').test(normText);
        if (wordMatch) {
          correctnessVerdict = 'correct';
          correctnessReason = `Matches ground truth reference "${targetTruth}"`;
          isCorrect = true;
        } else {
          correctnessVerdict = 'incorrect';
          correctnessReason = `Does not assert ground truth reference "${targetTruth}"`;
          isCorrect = false;
        }
      }
    } else {
      correctnessVerdict = 'unverified';
      correctnessReason = complianceStatus === 'pass'
        ? 'Structural compliance passed, but factual correctness is unverified (no ground truth)'
        : 'Structural compliance failed; correctness unverified';
      isCorrect = null;
    }
  }

  let semanticSimilarityScore: number | null = null;
  const refText = (task.expectedGroundTruth || task.expectedExact || expectedGroundTruth || task.expectedSubstring || '').trim();
  if (refText) {
    const wordsOut = new Set(trimmed.toLowerCase().split(/\s+/));
    const wordsRef = new Set(refText.toLowerCase().split(/\s+/));
    let intersection = 0;
    wordsRef.forEach(w => { if (wordsOut.has(w)) intersection++; });
    semanticSimilarityScore = Number((intersection / Math.max(1, wordsRef.size)).toFixed(2));
  }

  return {
    complianceStatus,
    complianceReason,
    correctnessVerdict,
    correctnessReason,
    isCorrect,
    semanticSimilarityScore
  };
}

export async function evaluateTaskOutcomeAsync(
  text: string,
  task: TestTaskItem,
  options?: {
    expectedGroundTruth?: string;
    sandboxRunner?: (params: {
      code: string;
      entryPoint: string;
      tests: Array<{ input: unknown[]; expectedOutput?: unknown; expectedException?: string }>;
      timeoutSeconds?: number;
    }) => Promise<CodeSandboxResponse>;
  }
): Promise<DetailedEvaluationResult> {
  if (task.validationMode !== 'code_execution' || !task.codeExecutionSpec) {
    return evaluateTaskOutcome(text, task, options?.expectedGroundTruth);
  }

  const trimmed = (text || '').trim();
  const spec = task.codeExecutionSpec;
  if (!trimmed) {
    return {
      complianceStatus: 'fail',
      complianceReason: 'Empty Python response',
      correctnessVerdict: 'incorrect',
      correctnessReason: 'Empty code output cannot pass unit tests',
      isCorrect: false,
      testsPassed: 0,
      testsTotal: spec.tests.length
    };
  }

  const hasEntryDef = new RegExp(`def\\s+${spec.entryPoint}\\s*\\(`).test(trimmed);
  let sandboxResult: CodeSandboxResponse;
  if (options?.sandboxRunner) {
    sandboxResult = await options.sandboxRunner({
      code: trimmed,
      entryPoint: spec.entryPoint,
      tests: spec.tests,
      timeoutSeconds: 3
    });
  } else {
    try {
      const res = await fetch('/api/evaluate/code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          language: 'python',
          code: trimmed,
          entryPoint: spec.entryPoint,
          tests: spec.tests,
          timeoutSeconds: 3
        })
      });
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      const rawBody = await res.text();
      if (!rawBody.trim() || contentType.includes('text/html') || rawBody.trim().startsWith('<!doctype')) {
        sandboxResult = {
          executed: false,
          indeterminate: true,
          passed: false,
          passedCount: 0,
          totalCount: spec.tests.length,
          details: [],
          error: 'Python sandbox API unavailable in static preview'
        };
      } else {
        sandboxResult = JSON.parse(rawBody) as CodeSandboxResponse;
      }
    } catch (err) {
      sandboxResult = {
        executed: false,
        indeterminate: true,
        passed: false,
        passedCount: 0,
        totalCount: spec.tests.length,
        details: [],
        error: err instanceof Error ? err.message : 'Sandbox call failed'
      };
    }
  }

  if (sandboxResult.indeterminate || !sandboxResult.executed) {
    return {
      complianceStatus: hasEntryDef ? 'pass' : 'fail',
      complianceReason: hasEntryDef
        ? `Function def ${spec.entryPoint} present; sandbox unavailable`
        : `Function def ${spec.entryPoint} missing`,
      correctnessVerdict: 'indeterminate',
      correctnessReason: sandboxResult.error || 'Isolated Python sandbox unavailable; excluded from verified accuracy',
      isCorrect: null,
      testsPassed: 0,
      testsTotal: spec.tests.length
    };
  }

  const allPassed = Boolean(sandboxResult.passed);
  const firstFail = sandboxResult.details?.find(d => !d.passed);
  return {
    complianceStatus: hasEntryDef && !sandboxResult.error?.startsWith('Compile') ? 'pass' : 'fail',
    complianceReason: allPassed
      ? `Sandbox passed ${sandboxResult.passedCount}/${sandboxResult.totalCount} tests`
      : sandboxResult.error || `Passed ${sandboxResult.passedCount}/${sandboxResult.totalCount} tests`,
    correctnessVerdict: allPassed ? 'correct' : 'incorrect',
    correctnessReason: allPassed
      ? `All ${sandboxResult.totalCount} isolated Python unit tests passed`
      : firstFail?.error || sandboxResult.error || `Failed unit tests (${sandboxResult.passedCount}/${sandboxResult.totalCount})`,
    isCorrect: allPassed,
    testsPassed: sandboxResult.passedCount,
    testsTotal: sandboxResult.totalCount,
    semanticSimilarityScore: sandboxResult.totalCount > 0
      ? Number((sandboxResult.passedCount / sandboxResult.totalCount).toFixed(2))
      : 0
  };
}

/**
 * Computes ECPC (Energy Cost Per Correct Answer in J) and EPCL (Energy Per Correct Token in J/tok).
 * Returns null (UNDEFINED) whenever correctness is false/unverified, never returning 0 J for failed answers.
 * Never includes isolated judge_energy_j in the energy numerator or denominator.
 */
export function computeEcpcAndEpcl(params: {
  totalJoules: number;
  isCorrect: boolean | null;
  completionTokens: number;
}): { ecpcJ: number | null; epclJPerToken: number | null } {
  const { totalJoules, isCorrect, completionTokens } = params;
  if (isCorrect !== true || !Number.isFinite(totalJoules) || totalJoules < 0) {
    return { ecpcJ: null, epclJPerToken: null };
  }
  const ecpcJ = Number(totalJoules.toFixed(3));
  const epclJPerToken =
    completionTokens > 0 ? Number((totalJoules / completionTokens).toFixed(4)) : null;
  return { ecpcJ, epclJPerToken };
}

/**
 * Calculates model memory footprint in GB based on parameter count and quantization
 */
export function calculateModelMemoryGB(
  model: OllamaModelInfo,
  quant: QuantizationLevel
): number {
  const rawBaseFP16GB = model.parameterSizeB * 2;
  const quantWeightGB = rawBaseFP16GB * quant.memoryMultiplier;
  const kvCacheOverheadGB = Math.min(1.5, model.parameterSizeB * 0.08);
  return Number((quantWeightGB + kvCacheOverheadGB).toFixed(2));
}

/**
 * Predicts theoretical and practical tokens per second based on memory bandwidth and compute
 */
export function estimateTokenSpeed(
  model: OllamaModelInfo,
  hardware: HardwareProfile,
  quant: QuantizationLevel,
  envMode: ExecutionEnvironmentMode = 'quiet_lab'
): { promptTokensPerSec: number; genTokensPerSec: number } {
  if (model.isCloud) {
    if (model.cloudCapability === 'video_impacts') {
      return { promptTokensPerSec: 120.0, genTokensPerSec: 24.0 };
    }
    const baseCloudSpeed = model.parameterSizeB <= 25 ? 85 : model.parameterSizeB <= 40 ? 64 : 46;
    return {
      promptTokensPerSec: Number((baseCloudSpeed * 6).toFixed(1)),
      genTokensPerSec: Number(baseCloudSpeed.toFixed(1))
    };
  }
  const modelMemoryGB = calculateModelMemoryGB(model, quant);
  const theoreticalGenSpeed = (hardware.memoryBandwidthGBs / modelMemoryGB) * 0.65;
  const cpuFactor = hardware.category === 'cpu_only' ? 0.35 : 1.0;
  const turboFactor = envMode === 'quiet_lab' ? 0.92 : 1.0;
  const genSpeed = Math.max(1.2, (theoreticalGenSpeed * cpuFactor * turboFactor) / quant.computePenaltyMultiplier);
  const prefillSpeed = genSpeed * (hardware.category === 'cpu_only' ? 3.5 : 7.5);

  return {
    promptTokensPerSec: Number(prefillSpeed.toFixed(1)),
    genTokensPerSec: Number(genSpeed.toFixed(1))
  };
}

/**
 * Calculates instantaneous power draw (Watts) during inference
 */
export function calculatePowerDrawWatts(
  hardware: HardwareProfile,
  phase: 'idle' | 'prefill' | 'decode' | 'cold_load',
  model: OllamaModelInfo,
  quant: QuantizationLevel,
  envMode: ExecutionEnvironmentMode = 'quiet_lab'
): number {
  if (phase === 'idle') return hardware.idleWatts;

  const dynamicRange = hardware.maxComputeWatts - hardware.idleWatts;
  const modelMemoryGB = calculateModelMemoryGB(model, quant);
  const turboPowerScale = envMode === 'quiet_lab' ? 0.88 : 1.0;

  if (phase === 'cold_load') {
    return Number((hardware.idleWatts + dynamicRange * 0.45 * turboPowerScale).toFixed(1));
  }

  if (phase === 'prefill') {
    return Number((hardware.idleWatts + dynamicRange * 0.92 * hardware.efficiencyCoefficient * turboPowerScale).toFixed(1));
  }

  const memorySaturation = Math.min(1.0, 0.45 + (modelMemoryGB / Math.max(1, hardware.vramGB)) * 0.5);
  const power = hardware.idleWatts + dynamicRange * memorySaturation * hardware.efficiencyCoefficient * turboPowerScale;

  return Number(Math.min(hardware.maxComputeWatts, Math.max(hardware.idleWatts, power)).toFixed(1));
}

/**
 * Generates or validates a BaselineSessionEvidence block adhering to CasualWatt ADR-005 / ADR-006 / semi-range n=3.
 */
export function evaluateBaselineSession(params: {
  protocol: BaselineProtocolId;
  hardware: HardwareProfile;
  envMode: ExecutionEnvironmentMode;
  preBlockMeans?: number[];
  postBlockMeans?: number[];
}): BaselineSessionEvidence {
  const { protocol, hardware, envMode, preBlockMeans, postBlockMeans } = params;

  const noiseAmp = envMode === 'quiet_lab' ? 0.6 : 2.8;
  const blockDuration = protocol === 'baseline_legacy_v1' ? 30 : 20;

  const preMeans = preBlockMeans && preBlockMeans.length >= 3
    ? preBlockMeans
    : [0, 1, 2].map(() =>
        Number((hardware.idleWatts + (Math.random() - 0.5) * noiseAmp).toFixed(2))
      );

  const blocks: BaselineBlock[] = preMeans.map((m, idx) => ({
    blockIndex: idx + 1,
    period: 'pre',
    durationS: blockDuration,
    meanWatts: m,
    energyJ: Number((m * blockDuration).toFixed(2))
  }));

  if (protocol === 'baseline_legacy_v1') {
    const sorted = [...preMeans].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    const semiRange = (Math.max(...preMeans) - Math.min(...preMeans)) / 2;
    return {
      protocol,
      blocks,
      preMeanWatts: Number((preMeans.reduce((a, b) => a + b, 0) / preMeans.length).toFixed(2)),
      postMeanWatts: null,
      baselineWatts: Number(median.toFixed(2)),
      driftWatts: null,
      uncertaintyWatts: Number(semiRange.toFixed(3)),
      uncertaintyMethod: 'legacy_median_pre',
      isStable: semiRange < Math.max(2.0, hardware.idleWatts * 0.12),
      statusReason: 'Legacy 3x30s pre-only median baseline (no post-run drift check)'
    };
  }

  const postMeans = postBlockMeans && postBlockMeans.length >= 3
    ? postBlockMeans
    : [0, 1, 2].map(() =>
        Number((hardware.idleWatts + (envMode === 'quiet_lab' ? 0.2 : 1.1) + (Math.random() - 0.5) * noiseAmp).toFixed(2))
      );

  postMeans.forEach((m, idx) => {
    blocks.push({
      blockIndex: idx + 1,
      period: 'post',
      durationS: blockDuration,
      meanWatts: m,
      energyJ: Number((m * blockDuration).toFixed(2))
    });
  });

  const preMean = preMeans.reduce((a, b) => a + b, 0) / preMeans.length;
  const postMean = postMeans.reduce((a, b) => a + b, 0) / postMeans.length;
  const combinedMean = (preMean + postMean) / 2;
  const driftWatts = postMean - preMean;

  const preSemiRange = (Math.max(...preMeans) - Math.min(...preMeans)) / 2;
  const postSemiRange = (Math.max(...postMeans) - Math.min(...postMeans)) / 2;
  const uncertaintyWatts = Math.max(preSemiRange, postSemiRange, Math.abs(driftWatts) / 2);

  const driftThreshold = Math.max(2.5, hardware.idleWatts * 0.15);
  const isStable = Math.abs(driftWatts) <= driftThreshold && uncertaintyWatts <= driftThreshold;

  return {
    protocol,
    blocks,
    preMeanWatts: Number(preMean.toFixed(2)),
    postMeanWatts: Number(postMean.toFixed(2)),
    baselineWatts: Number(combinedMean.toFixed(2)),
    driftWatts: Number(driftWatts.toFixed(2)),
    uncertaintyWatts: Number(uncertaintyWatts.toFixed(3)),
    uncertaintyMethod: 'semi_range_n3',
    isStable,
    statusReason: isStable
      ? `Pre/Post drift (${driftWatts >= 0 ? '+' : ''}${driftWatts.toFixed(2)}W) within quality gate`
      : `Thermal/background drift (${driftWatts >= 0 ? '+' : ''}${driftWatts.toFixed(2)}W) exceeds gate`
  };
}

/**
 * Estimates remote Cloud C5 server energy using an asymmetric EcoLogits-style datasheet model.
 * Kept strictly in domain 'cloud_server' and never summed with local measurements.
 */
export function estimateCloudServerModelledEnergy(params: {
  model: OllamaModelInfo;
  promptTokens: number;
  completionTokens: number;
  region: CarbonGridRegion;
}): { joules: number; uncertaintyJ: number; method: string } {
  const { model, promptTokens, completionTokens } = params;
  if (model.cloudCapability === 'video_impacts') {
    return estimateEcoLogitsVideoImpactEnergy({ model, durationSeconds: 5 });
  }
  const activeParamsB = model.parameterSizeB;
  const joulesPerDecodeToken = 0.085 * activeParamsB + 0.12;
  const joulesPerPromptToken = joulesPerDecodeToken * 0.14;
  const rawJoules = promptTokens * joulesPerPromptToken + completionTokens * joulesPerDecodeToken;
  return {
    joules: Number(rawJoules.toFixed(3)),
    uncertaintyJ: Number((rawJoules * 0.25).toFixed(3)),
    method: 'ecologits-c5-analytical'
  };
}

/**
 * EcoLogits video_impacts analytical C5 energy model for video generation models
 * (ByteDance, Kling AI, Runway) for a default 5-second 720p synthesis clip.
 */
export function estimateEcoLogitsVideoImpactEnergy(params: {
  model: OllamaModelInfo;
  durationSeconds?: number;
}): { joules: number; uncertaintyJ: number; method: string } {
  const { model, durationSeconds = 5 } = params;
  const scaleFactor = Math.max(0.5, model.parameterSizeB / 45.0);
  // Multi-GPU diffusion-transformer clip rendering (~42 kJ/s * scaleFactor)
  const rawJoules = durationSeconds * 42_000 * scaleFactor;
  return {
    joules: Number(rawJoules.toFixed(1)),
    uncertaintyJ: Number((rawJoules * 0.35).toFixed(1)),
    method: 'ecologits-video-impacts-c5'
  };
}

/**
 * Estimates wide-area network transport energy strictly in domain 'network_nic'.
 * Kept separate from datacenter compute ('cloud_server') and local hardware ('host_*').
 */
export function estimateNetworkTransferEnergy(
  requestBytes: number,
  responseBytes: number
): TypedEnergyEstimand {
  const totalBytes = Math.max(0, requestBytes + responseBytes);
  // Typical wide-area transmission + TLS overhead ~0.06 kWh/GB = 0.000216 J/byte, plus small client NIC baseline ~0.05 J
  const joules = Number((0.05 + totalBytes * 0.000216).toFixed(4));
  return {
    kind: 'modelled',
    domain: 'network_nic',
    method: 'wan-bytes-intensity-model',
    joules,
    uncertaintyJ: Number((joules * 0.35).toFixed(4)),
    status: 'QUALIFIED'
  };
}

/**
 * Calculates full benchmark metrics obeying CasualWatt non-negotiable invariants:
 * - Never clamps negative incremental energy (E_inc < 0) to 0.0
 * - Keeps typed estimands separate (gross, incremental, allocated, cloud_modelled, network, judge)
 */
export function calculateBenchmarkMetrics(params: {
  promptTokens: number;
  completionTokens: number;
  promptDurationMs: number;
  evalDurationMs: number;
  hardware: HardwareProfile;
  model: OllamaModelInfo;
  quant: QuantizationLevel;
  gridRegion: CarbonGridRegion;
  baselineEvidence: BaselineSessionEvidence;
  domain: EnergyDomain;
  isLiveHardwareMeter?: boolean;
  envMode?: ExecutionEnvironmentMode;
  judgeEnergyJ?: number | null;
  customCostPerKWh?: number;
  measuredGrossJoulesOverride?: number;
  networkEnergy?: TypedEnergyEstimand | null;
}): BenchmarkMetrics {
  const {
    promptTokens,
    completionTokens,
    promptDurationMs,
    evalDurationMs,
    hardware,
    model,
    quant,
    gridRegion,
    baselineEvidence,
    domain,
    isLiveHardwareMeter = false,
    envMode = 'quiet_lab',
    judgeEnergyJ = null,
    customCostPerKWh,
    measuredGrossJoulesOverride,
    networkEnergy = null
  } = params;

  const totalTokens = promptTokens + completionTokens;
  const totalDurationMs = Math.max(1, promptDurationMs + evalDurationMs);
  const evalDurationSec = evalDurationMs / 1000;
  const promptDurationSec = promptDurationMs / 1000;
  const totalDurationSec = totalDurationMs / 1000;

  const tokensPerSecond = completionTokens > 0 && evalDurationSec > 0
    ? Number((completionTokens / evalDurationSec).toFixed(1))
    : 0;

  const prefillPowerWatts = calculatePowerDrawWatts(hardware, 'prefill', model, quant, envMode);
  const decodePowerWatts = calculatePowerDrawWatts(hardware, 'decode', model, quant, envMode);

  const prefillJoules = prefillPowerWatts * promptDurationSec;
  const decodeJoules = decodePowerWatts * evalDurationSec;
  const grossJoules = measuredGrossJoulesOverride !== undefined
    ? Number(measuredGrossJoulesOverride.toFixed(3))
    : Number((prefillJoules + decodeJoules).toFixed(3));

  const avgPowerWatts = totalDurationSec > 0
    ? Number((grossJoules / totalDurationSec).toFixed(1))
    : decodePowerWatts;
  const peakPowerWatts = Math.max(prefillPowerWatts, decodePowerWatts);

  const baselineEnergyJ = baselineEvidence.baselineWatts * totalDurationSec;
  const rawIncrementalJ = Number((grossJoules - baselineEnergyJ).toFixed(3));
  const incrementalUncertaintyJ = Number((baselineEvidence.uncertaintyWatts * totalDurationSec).toFixed(3));

  const baseStatus: QualityStatus = isLiveHardwareMeter
    ? (baselineEvidence.isStable ? 'VALID' : 'QUALIFIED')
    : 'QUALIFIED';

  const incStatus: QualityStatus = !baselineEvidence.isStable
    ? 'INCONCLUSIVE'
    : rawIncrementalJ < 0
      ? 'INCONCLUSIVE'
      : baseStatus;

  const grossEnergy: TypedEnergyEstimand = {
    kind: isLiveHardwareMeter ? 'measured' : 'modelled',
    domain,
    method: isLiveHardwareMeter ? 'trapezoidal-counter-delta' : 'bandwidth-tdp-physics-model',
    joules: grossJoules,
    uncertaintyJ: isLiveHardwareMeter ? Number((grossJoules * 0.02).toFixed(3)) : Number((grossJoules * 0.12).toFixed(3)),
    status: baseStatus
  };

  const incrementalEnergy: TypedEnergyEstimand = {
    kind: 'derived',
    domain,
    method: baselineEvidence.protocol,
    joules: rawIncrementalJ,
    uncertaintyJ: incrementalUncertaintyJ,
    status: incStatus
  };

  const allocRatio = envMode === 'quiet_lab' ? 0.96 : 0.88;
  const allocatedEnergy: TypedEnergyEstimand = {
    kind: 'allocated',
    domain,
    method: 'process-tree-pid-share',
    joules: Number((rawIncrementalJ * allocRatio).toFixed(3)),
    uncertaintyJ: Number((incrementalUncertaintyJ * 1.15).toFixed(3)),
    status: incStatus
  };

  const cloudEstimate = estimateCloudServerModelledEnergy({
    model,
    promptTokens,
    completionTokens,
    region: gridRegion
  });

  const cloudModelledEnergy: TypedEnergyEstimand = {
    kind: 'modelled',
    domain: 'cloud_server',
    method: cloudEstimate.method,
    joules: cloudEstimate.joules,
    uncertaintyJ: cloudEstimate.uncertaintyJ,
    status: 'QUALIFIED'
  };

  const judgeEnergy: TypedEnergyEstimand | null = judgeEnergyJ !== null
    ? {
        kind: 'modelled',
        domain,
        method: 'isolated-judge-boundary',
        joules: judgeEnergyJ,
        uncertaintyJ: Number((judgeEnergyJ * 0.1).toFixed(3)),
        status: 'QUALIFIED'
      }
    : null;

  const totalWattHours = Number((grossJoules / 3600).toFixed(6));
  const whPerToken = totalTokens > 0 ? Number((totalWattHours / totalTokens).toFixed(8)) : 0;
  const joulesPerToken = totalTokens > 0 ? Number((grossJoules / totalTokens).toFixed(4)) : 0;

  const effectiveCostPerKWh = customCostPerKWh ?? gridRegion.defaultCostPerKWh;
  const cost = Number(((totalWattHours / 1000) * effectiveCostPerKWh).toFixed(6));
  const co2Grams = Number(((totalWattHours / 1000) * gridRegion.gCO2PerKWh).toFixed(4));

  const equivalencies: EnergyEquivalencies = {
    smartphoneCharges: Number((totalWattHours / 15.0).toFixed(4)),
    electricCarMeters: Number((totalWattHours / 0.18).toFixed(2)),
    boiledWaterMl: Number((totalWattHours / 0.093).toFixed(2)),
    ledBulbMinutes: Number(((totalWattHours / 9.0) * 60).toFixed(2))
  };

  return {
    promptTokens,
    completionTokens,
    totalTokens,
    promptDurationMs,
    evalDurationMs,
    totalDurationMs,
    tokensPerSecond,
    avgPowerWatts,
    peakPowerWatts,
    grossEnergy,
    incrementalEnergy,
    allocatedEnergy,
    cloudModelledEnergy,
    networkEnergy,
    judgeEnergy,
    totalJoules: grossJoules,
    incrementalJoules: rawIncrementalJ,
    totalWattHours,
    whPerToken,
    joulesPerToken,
    cost,
    co2Grams,
    equivalencies
  };
}

export function wilsonScoreInterval95(successes: number, total: number): [number, number] {
  if (total <= 0) return [0, 0];
  const z = 1.959963984540054;
  const p = successes / total;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denom;
  const halfWidth = (z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total)) / denom;
  return [
    Number(Math.max(0, center - halfWidth).toFixed(4)),
    Number(Math.min(1, center + halfWidth).toFixed(4))
  ];
}

export function computeParetoFrontier(candidates: Omit<ParetoCandidateMetric, 'isOnFrontier'>[]): ParetoCandidateMetric[] {
  const evaluated = candidates.map(c => {
    if (c.accuracyScored <= 0 || c.energyPerCorrectJ === null) {
      return { ...c, energyPerCorrectJ: null, isOnFrontier: false };
    }
    return { ...c, isOnFrontier: false };
  });

  return evaluated.map(cand => {
    const candEnergy = cand.energyPerCorrectJ;
    if (candEnergy === null || cand.accuracyScored <= 0) {
      return cand;
    }

    const isDominated = evaluated.some(other => {
      if (other.id === cand.id || other.energyPerCorrectJ === null) return false;
      const atLeastAsGood =
        other.accuracyScored >= cand.accuracyScored &&
        other.coverage >= cand.coverage &&
        other.energyPerCorrectJ <= candEnergy;
      const strictlyBetter =
        other.accuracyScored > cand.accuracyScored ||
        other.coverage > cand.coverage ||
        other.energyPerCorrectJ < candEnergy;
      return atLeastAsGood && strictlyBetter;
    });

    return { ...cand, isOnFrontier: !isDominated };
  });
}

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Generates canonical CSV aligned with Python CasualWatt v2 export contract (`raw_status` + `quality_verdict`).
 */
export function exportCanonicalRunsToCsv(runs: BenchmarkResult[]): string {
  const headers = [
    'run_id',
    'wall_time_utc',
    'execution_target',
    'cloud_provider',
    'model',
    'quantization',
    'hardware',
    'source_mode',
    'domain',
    'raw_status',
    'quality_verdict',
    'snr',
    'drift_percent',
    'cv_percent',
    'quiescence_ready',
    'gate_reasons',
    'baseline_protocol',
    'prompt_tokens',
    'completion_tokens',
    'total_tokens',
    'duration_s',
    'tokens_per_sec',
    'avg_power_w',
    'gross_energy_j',
    'incremental_energy_j_signed',
    'cloud_c5_modelled_j',
    'network_energy_j',
    'isolated_judge_energy_j',
    'compliance_status',
    'correctness_verdict',
    'semantic_similarity',
    'is_correct',
    'ecpc_j',
    'epcl_j_per_token',
    'cost',
    'co2_grams'
  ];

  const rows = runs.map((r) => {
    const rawStatus = r.rawStatus || r.qualityStatus || 'QUALIFIED';
    const verdict = r.qualityBadge || mapRawStatusToUiBadge(rawStatus);
    const derived = r.evaluation
      ? computeEcpcAndEpcl({
          totalJoules: r.totalJoules,
          isCorrect: r.evaluation.isCorrect,
          completionTokens: r.completionTokens
        })
      : { ecpcJ: null, epclJPerToken: null };
    return [
      r.runId || r.id,
      r.wallTimeUtc || new Date(r.timestamp).toISOString(),
      r.executionTarget || 'local_ollama',
      r.cloudProvider || '',
      r.modelName,
      r.quantization,
      r.hardware?.name || 'Unknown',
      r.sourceMode || (r.isSimulated ? 'simulator' : 'ollama_live_modelled_power'),
      r.grossEnergy?.domain || 'simulated_physics',
      rawStatus,
      verdict,
      r.qualityMetrics?.snr ?? '',
      r.qualityMetrics?.driftPercent ?? '',
      r.qualityMetrics?.cvPercent ?? '',
      r.qualityMetrics?.quiescenceReady ?? '',
      (r.qualityMetrics?.reasons || r.qualityNotes || []).join(' | '),
      r.protocolRecord?.baselineProtocol || 'baseline_legacy_v1',
      r.promptTokens,
      r.completionTokens,
      r.totalTokens,
      (r.totalDurationMs / 1000).toFixed(3),
      r.tokensPerSecond,
      r.avgPowerWatts,
      r.totalJoules,
      r.incrementalJoules !== undefined && r.incrementalJoules !== null ? r.incrementalJoules : '',
      r.cloudModelledEnergy?.joules ?? '',
      r.networkEnergy?.joules ?? '',
      r.evaluation?.judgeEnergyJ ?? '',
      r.evaluation?.complianceStatus ?? '',
      r.evaluation?.correctnessVerdict ?? '',
      r.evaluation?.semanticSimilarityScore ?? '',
      r.evaluation?.isCorrect ?? '',
      r.evaluation?.ecpcJ ?? derived.ecpcJ ?? '',
      r.evaluation?.epclJPerToken ?? derived.epclJPerToken ?? '',
      r.cost.toFixed(6),
      r.co2Grams.toFixed(4)
    ].map(escapeCsvCell);
  });

  return [headers.join(','), ...rows.map((row) => row.join(','))].join('\n') + '\n';
}

function escapeHtml(text: unknown): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Generates a self-contained static HTML report artifact for download and offline sharing.
 */
export function buildStandaloneHtmlReport(payload: {
  title: string;
  generatedAtUtc?: string;
  runs?: BenchmarkResult[];
  candidates?: Array<Record<string, unknown>>;
  metadata?: Record<string, unknown>;
}): string {
  const generated = escapeHtml(payload.generatedAtUtc || new Date().toISOString());
  const title = escapeHtml(payload.title || 'CasualWatt Energy & Quality Report');
  const runs = payload.runs || [];
  const candidates = payload.candidates || [];

  const candidateRows = candidates
    .map((c) => {
      const acc = typeof c.accuracyScored === 'number' ? `${(c.accuracyScored * 100).toFixed(1)}%` : '—';
      const ecpc = typeof c.energyPerCorrectJ === 'number' ? `${c.energyPerCorrectJ} J` : 'UNDEFINED';
      const epcl = typeof c.epclJPerToken === 'number' ? `${c.epclJPerToken} J/tok` : 'UNDEFINED';
      const domain = escapeHtml(c.domain || '');
      return `<tr>
        <td>${escapeHtml(c.label || c.id)}</td>
        <td>${escapeHtml(c.executionTarget || 'local_ollama')}</td>
        <td>${domain}</td>
        <td>${acc}</td>
        <td>${ecpc}</td>
        <td>${epcl}</td>
        <td>${c.isOnFrontier ? '<span class="badge valid">FRONTIER</span>' : '—'}</td>
      </tr>`;
    })
    .join('\n');

  const runRows = runs
    .map((r) => {
      const rawStatus = r.rawStatus || r.qualityStatus || 'QUALIFIED';
      const badge = r.qualityBadge || mapRawStatusToUiBadge(rawStatus);
      const badgeCls = badge === 'VALID' ? 'valid' : badge === 'UNCERTAIN' ? 'uncertain' : 'unavail';
      const inc = r.incrementalJoules !== null && r.incrementalJoules !== undefined ? `${r.incrementalJoules} J` : '—';
      const derived = r.evaluation
        ? computeEcpcAndEpcl({
            totalJoules: r.totalJoules ?? 0,
            isCorrect: r.evaluation.isCorrect,
            completionTokens: r.completionTokens ?? 0
          })
        : { ecpcJ: null, epclJPerToken: null };
      const ecpc = r.evaluation?.ecpcJ ?? derived.ecpcJ;
      const epcl = r.evaluation?.epclJPerToken ?? derived.epclJPerToken;
      const compliance = r.evaluation?.complianceStatus ? r.evaluation.complianceStatus.toUpperCase() : 'N/A';
      const verdict = r.evaluation
        ? r.evaluation.correctnessVerdict
          ? r.evaluation.correctnessVerdict.toUpperCase()
          : r.evaluation.isCorrect === true
            ? 'CORRECT'
            : r.evaluation.isCorrect === false
              ? 'INCORRECT'
              : 'UNVERIFIED'
        : 'UNSCORED';
      const verdictCls =
        verdict === 'CORRECT' ? 'valid' : verdict === 'INCORRECT' ? 'unavail' : 'uncertain';
      const correctness = r.evaluation
        ? `<small>Conf: ${escapeHtml(compliance)}</small><br/><span class="badge ${verdictCls}">${escapeHtml(verdict)}</span>`
        : 'Unscored';
      return `<tr>
        <td>${escapeHtml(r.runId || r.id)}</td>
        <td>${escapeHtml(r.modelName)}</td>
        <td>${escapeHtml(r.executionTarget || 'local_ollama')}</td>
        <td>${escapeHtml(r.grossEnergy?.domain || '')}</td>
        <td><span class="badge ${badgeCls}">${escapeHtml(badge)}</span> <small>(${escapeHtml(rawStatus)})</small></td>
        <td>${correctness}</td>
        <td>${r.totalTokens}</td>
        <td>${r.totalJoules} J</td>
        <td>${ecpc !== null && ecpc !== undefined ? `${ecpc} J` : 'UNDEFINED'}</td>
        <td>${epcl !== null && epcl !== undefined ? `${epcl} J/tok` : 'UNDEFINED'}</td>
        <td>${inc}</td>
        <td>${r.cloudModelledEnergy?.joules ?? '—'} J</td>
      </tr>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${title}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background:#020617; color:#e2e8f0; margin:0; padding:32px; }
    .container { max-width:1100px; margin:0 auto; }
    h1 { color:#34d399; margin-bottom:4px; }
    .meta { color:#94a3b8; font-size:13px; margin-bottom:24px; }
    table { width:100%; border-collapse:collapse; margin:16px 0 32px; background:#0f172a; border-radius:8px; overflow:hidden; }
    th, td { text-align:left; padding:10px 12px; border-bottom:1px solid #1e293b; font-size:13px; }
    th { background:#020617; color:#94a3b8; text-transform:uppercase; font-size:11px; letter-spacing:0.05em; }
    .badge { padding:2px 8px; border-radius:4px; font-weight:700; font-size:11px; }
    .valid { background:#064e3b; color:#6ee7b7; }
    .uncertain { background:#451a03; color:#fcd34d; }
    .unavail { background:#4c0519; color:#fda4af; }
  </style>
</head>
<body>
  <div class="container">
    <h1>${title}</h1>
    <div class="meta">Generated UTC: ${generated} • CasualWatt Energy &amp; Metrology Report</div>
    ${candidates.length > 0 ? `<h2>Pareto Comparison Summary</h2><table><thead><tr><th>Candidate</th><th>Target</th><th>Domain</th><th>Accuracy</th><th>ECPC</th><th>EPCL</th><th>Pareto</th></tr></thead><tbody>${candidateRows}</tbody></table>` : ''}
    ${runs.length > 0 ? `<h2>Measured &amp; Modelled Runs (${runs.length})</h2><table><thead><tr><th>Run ID</th><th>Model</th><th>Target</th><th>Domain</th><th>Quality Gate</th><th>Answer</th><th>Tokens</th><th>Gross</th><th>ECPC</th><th>EPCL</th><th>Incremental (Signed)</th><th>Cloud C5</th></tr></thead><tbody>${runRows}</tbody></table>` : ''}
  </div>
</body>
</html>`;
}
