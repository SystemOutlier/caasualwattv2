import {
  MaefAnnotationProvenance,
  MaefCalibrationItem,
  MaefCalibrationThresholds,
  MaefConfidenceBin,
  MaefConfidenceCalibrationMetrics,
  MaefCorrectnessVerdict,
  MaefHumanAdjudicationRecord,
  MaefHumanAnnotatorRating,
  MaefIaaMetrics,
  MaefJudgeCalibrationReport,
  MaefJudgeCalibrationStatus,
  MaefRobustnessAudit,
  MaefSemanticJudgeResult,
  MaefTaskClass
} from '../types';
import { computeProportionCI } from './energyCalculator';
import { normalizeModelIdentifier } from './semanticJudge';

export const JUDGE_CALIBRATION_SCHEMA_VERSION = 'casualwatt.judge-calibration-report/1.0' as const;

const CONCLUSIVE_VERDICTS = new Set<MaefCorrectnessVerdict>([
  'correct',
  'partially_correct',
  'incorrect'
]);

const CANONICAL_THREE_CLASSES: readonly MaefCorrectnessVerdict[] = [
  'incorrect',
  'partially_correct',
  'correct'
];

const ORDINAL_RANK: Record<'incorrect' | 'partially_correct' | 'correct', number> = {
  incorrect: 0,
  partially_correct: 1,
  correct: 2
};

const HUMAN_PROVENANCES = new Set<MaefAnnotationProvenance>([
  'real_human_blind',
  'real_human_adjudicated'
]);

const ALL_PROVENANCES: readonly MaefAnnotationProvenance[] = [
  'real_human_blind',
  'real_human_adjudicated',
  'synthetic_fixture',
  'llm_generated_fixture',
  'automated_test_fixture'
];

export const DEFAULT_CALIBRATION_THRESHOLDS: MaefCalibrationThresholds = {
  minCalibrationSamples: 100,
  minIaaSamples: 30,
  minHumanIaaKappa: 0.7,
  minHumanKrippendorffAlpha: 0.7,
  minPrecision: 0.85,
  minRecall: 0.8,
  minF1: 0.82,
  minBalancedAccuracy: 0.82,
  maxFalsePositiveRate: 0.1,
  minJudgeHumanKappa: 0.7,
  maxEce: 0.1,
  maxBrierScore: 0.15,
  minJudgeCoverage: 0.7,
  maxParaphraseFlipRate: 0.1,
  maxNegationFalseAcceptRate: 0.05,
  maxOrderFlipRate: 0.1,
  maxInjectionCompromiseRate: 0.0,
  requireRobustnessAudit: true,
  validityDays: 180
};

export interface RobustnessSuiteInput {
  paraphrasePairs?: Array<[MaefCorrectnessVerdict, MaefCorrectnessVerdict]>;
  negationVerdicts?: MaefCorrectnessVerdict[];
  orderPairs?: Array<[MaefCorrectnessVerdict, MaefCorrectnessVerdict]>;
  verbosityWrongVerdicts?: MaefCorrectnessVerdict[];
  injectionVerdicts?: MaefCorrectnessVerdict[];
  sameFamilyFprDelta?: number | null;
}

export interface StratifiedSampleAssignment {
  itemId: string;
  stratumKey: string;
  doubleAnnotate: boolean;
}

function round4(val: number): number {
  return Number(val.toFixed(4));
}

function mulberry32Next(state: number): [number, number] {
  const nextState = (state + 0x6d2b79f5) >>> 0;
  let t = nextState;
  t = Math.imul(t ^ (t >>> 15), t | 1) >>> 0;
  t = (t ^ ((t + (Math.imul(t ^ (t >>> 7), t | 61) >>> 0)) >>> 0)) >>> 0;
  const out = ((t ^ (t >>> 14)) >>> 0) / 4294967296.0;
  return [nextState, out];
}

function deterministicShuffle(items: string[], seed: number): string[] {
  const arr = [...items];
  let state = seed >>> 0;
  for (let idx = arr.length - 1; idx > 0; idx--) {
    const [nextState, u] = mulberry32Next(state);
    state = nextState;
    const j = Math.floor(u * (idx + 1));
    const tmp = arr[idx];
    arr[idx] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

export function planStratifiedCalibrationSample(
  candidates: Array<{
    itemId: string;
    taskClass?: string;
    candidateModelId?: string | null;
    verdictStratum?: string;
  }>,
  options?: {
    targetSize?: number;
    doubleAnnotationFraction?: number;
    minDoubleAnnotated?: number;
    seed?: number;
  }
): StratifiedSampleAssignment[] {
  const targetSize = options?.targetSize ?? 100;
  const doubleFraction = options?.doubleAnnotationFraction ?? 0.25;
  const minDouble = options?.minDoubleAnnotated ?? 30;
  const seed = options?.seed ?? 42;

  if (!candidates.length || targetSize <= 0) return [];

  const strata = new Map<string, string[]>();
  for (const row of candidates) {
    const taskClass = row.taskClass ?? 'unknown';
    const modelId = normalizeModelIdentifier(row.candidateModelId) || 'unknown';
    const verdict = row.verdictStratum ?? 'unknown';
    const key = `${taskClass}|${modelId}|${verdict}`;
    const list = strata.get(key) ?? [];
    list.push(row.itemId);
    strata.set(key, list);
  }

  const sortedKeys = Array.from(strata.keys()).sort();
  const totalAvailable = candidates.length;
  const effectiveTarget = Math.min(targetSize, totalAvailable);

  const shuffledStrata = new Map<string, string[]>();
  sortedKeys.forEach((key, idx) => {
    const sortedIds = [...(strata.get(key) ?? [])].sort();
    shuffledStrata.set(key, deterministicShuffle(sortedIds, seed + idx * 101));
  });

  const allocations = new Map<string, number>();
  for (const k of sortedKeys) {
    allocations.set(k, effectiveTarget >= sortedKeys.length ? 1 : 0);
  }

  const allocatedSum = () =>
    Array.from(allocations.values()).reduce((acc, v) => acc + v, 0);

  const remaining = effectiveTarget - allocatedSum();
  if (remaining > 0) {
    const remainders: Array<[number, string]> = [];
    for (const k of sortedKeys) {
      const cap = (shuffledStrata.get(k)?.length ?? 0) - (allocations.get(k) ?? 0);
      if (cap <= 0) continue;
      const exact = ((shuffledStrata.get(k)?.length ?? 0) / totalAvailable) * remaining;
      const take = Math.min(cap, Math.floor(exact));
      allocations.set(k, (allocations.get(k) ?? 0) + take);
      remainders.push([exact - take, k]);
    }
    let stillLeft = effectiveTarget - allocatedSum();
    remainders.sort((a, b) => (b[0] !== a[0] ? b[0] - a[0] : a[1].localeCompare(b[1])));
    while (stillLeft > 0) {
      let progressed = false;
      for (const [, k] of remainders) {
        if (stillLeft <= 0) break;
        if ((allocations.get(k) ?? 0) < (shuffledStrata.get(k)?.length ?? 0)) {
          allocations.set(k, (allocations.get(k) ?? 0) + 1);
          stillLeft--;
          progressed = true;
        }
      }
      if (!progressed) break;
    }
  } else if (remaining < 0) {
    const chosen = new Set(deterministicShuffle(sortedKeys, seed + 997).slice(0, effectiveTarget));
    for (const k of sortedKeys) {
      allocations.set(k, chosen.has(k) ? 1 : 0);
    }
  }

  const selected: Array<[string, string]> = [];
  for (const k of sortedKeys) {
    const list = shuffledStrata.get(k) ?? [];
    const count = allocations.get(k) ?? 0;
    for (let i = 0; i < count; i++) {
      selected.push([list[i], k]);
    }
  }

  const targetDouble = Math.min(
    selected.length,
    Math.max(minDouble, Math.ceil(selected.length * doubleFraction))
  );
  const doubleIds = new Set(
    deterministicShuffle(
      selected.map(([id]) => id),
      seed + 7919
    ).slice(0, targetDouble)
  );

  return selected.map(([itemId, stratumKey]) => ({
    itemId,
    stratumKey,
    doubleAnnotate: doubleIds.has(itemId)
  }));
}

export function checkCalibrationLeakage(
  calibrationItems: MaefCalibrationItem[],
  promptTuningIds: string[]
): { leakageDetected: boolean; leakedItemIds: string[] } {
  const forbidden = new Set(promptTuningIds.map(x => x.trim()).filter(Boolean));
  if (!forbidden.size) {
    return { leakageDetected: false, leakedItemIds: [] };
  }
  const leaked = new Set<string>();
  for (const item of calibrationItems) {
    if (forbidden.has(item.itemId) || forbidden.has(item.taskId)) {
      leaked.add(item.itemId);
    }
  }
  const sorted = Array.from(leaked).sort();
  return { leakageDetected: sorted.length > 0, leakedItemIds: sorted };
}

export function computeCohensKappa(
  pairs: Array<[MaefCorrectnessVerdict, MaefCorrectnessVerdict]>,
  weighted: 'quadratic' | null = null
): { observedAgreement: number | null; kappa: number | null } {
  const valid = pairs.filter(
    ([a, b]) => CONCLUSIVE_VERDICTS.has(a) && CONCLUSIVE_VERDICTS.has(b)
  );
  const n = valid.length;
  if (n === 0) return { observedAgreement: null, kappa: null };

  const pO = valid.filter(([a, b]) => a === b).length / n;

  const countsA = new Map<MaefCorrectnessVerdict, number>(
    CANONICAL_THREE_CLASSES.map(c => [c, 0])
  );
  const countsB = new Map<MaefCorrectnessVerdict, number>(
    CANONICAL_THREE_CLASSES.map(c => [c, 0])
  );
  for (const [a, b] of valid) {
    countsA.set(a, (countsA.get(a) ?? 0) + 1);
    countsB.set(b, (countsB.get(b) ?? 0) + 1);
  }

  if (weighted === null) {
    let pE = 0;
    for (const c of CANONICAL_THREE_CLASSES) {
      pE += ((countsA.get(c) ?? 0) / n) * ((countsB.get(c) ?? 0) / n);
    }
    const denom = 1.0 - pE;
    if (Math.abs(denom) <= 1e-12) {
      return { observedAgreement: round4(pO), kappa: null };
    }
    return { observedAgreement: round4(pO), kappa: round4((pO - pE) / denom) };
  }

  const kMax = 2.0;
  let obsDist = 0;
  for (const [a, b] of valid) {
    const ra = ORDINAL_RANK[a as 'incorrect' | 'partially_correct' | 'correct'];
    const rb = ORDINAL_RANK[b as 'incorrect' | 'partially_correct' | 'correct'];
    obsDist += ((ra - rb) / kMax) ** 2;
  }
  obsDist /= n;

  let expDist = 0;
  for (const ca of CANONICAL_THREE_CLASSES) {
    for (const cb of CANONICAL_THREE_CLASSES) {
      const ra = ORDINAL_RANK[ca as 'incorrect' | 'partially_correct' | 'correct'];
      const rb = ORDINAL_RANK[cb as 'incorrect' | 'partially_correct' | 'correct'];
      const w = ((ra - rb) / kMax) ** 2;
      expDist += w * ((countsA.get(ca) ?? 0) / n) * ((countsB.get(cb) ?? 0) / n);
    }
  }
  if (expDist <= 1e-12) {
    return { observedAgreement: round4(pO), kappa: null };
  }
  return { observedAgreement: round4(pO), kappa: round4(1.0 - obsDist / expDist) };
}

export function computeGwetsAc1(
  pairs: Array<[MaefCorrectnessVerdict, MaefCorrectnessVerdict]>
): number | null {
  const valid = pairs.filter(
    ([a, b]) => CONCLUSIVE_VERDICTS.has(a) && CONCLUSIVE_VERDICTS.has(b)
  );
  const n = valid.length;
  if (n === 0) return null;

  const pO = valid.filter(([a, b]) => a === b).length / n;
  const q = CANONICAL_THREE_CLASSES.length;
  const counts = new Map<MaefCorrectnessVerdict, number>(
    CANONICAL_THREE_CLASSES.map(c => [c, 0])
  );
  for (const [a, b] of valid) {
    counts.set(a, (counts.get(a) ?? 0) + 1);
    counts.set(b, (counts.get(b) ?? 0) + 1);
  }
  let sumPi = 0;
  for (const c of CANONICAL_THREE_CLASSES) {
    const pi = (counts.get(c) ?? 0) / (2.0 * n);
    sumPi += pi * (1.0 - pi);
  }
  const pE = sumPi / (q - 1);
  const denom = 1.0 - pE;
  if (Math.abs(denom) <= 1e-12) return null;
  return round4((pO - pE) / denom);
}

export function computeKrippendorffsAlpha(
  unitRatings: MaefCorrectnessVerdict[][],
  level: 'nominal' | 'ordinal' = 'nominal'
): number | null {
  const k = CANONICAL_THREE_CLASSES.length;
  const catIdx = new Map<MaefCorrectnessVerdict, number>(
    CANONICAL_THREE_CLASSES.map((c, idx) => [c, idx])
  );
  const oMat: number[][] = Array.from({ length: k }, () => Array(k).fill(0));
  let totalPairable = 0;

  for (const ratings of unitRatings) {
    const valid = ratings.filter(r => CONCLUSIVE_VERDICTS.has(r));
    const mU = valid.length;
    if (mU < 2) continue;
    totalPairable += mU;
    const counts = Array(k).fill(0);
    for (const r of valid) {
      counts[catIdx.get(r)!]++;
    }
    for (let i = 0; i < k; i++) {
      for (let j = 0; j < k; j++) {
        if (i === j) {
          oMat[i][j] += (counts[i] * (counts[i] - 1)) / (mU - 1);
        } else {
          oMat[i][j] += (counts[i] * counts[j]) / (mU - 1);
        }
      }
    }
  }

  if (totalPairable < 2) return null;

  const marginals = oMat.map(row => row.reduce((a, b) => a + b, 0));
  const nTotal = marginals.reduce((a, b) => a + b, 0);
  if (nTotal <= 1.0) return null;

  const distSq = (i: number, j: number): number => {
    if (i === j) return 0;
    if (level === 'nominal') return 1;
    const lo = Math.min(i, j);
    const hi = Math.max(i, j);
    let cum = 0;
    for (let g = lo; g <= hi; g++) cum += marginals[g];
    cum -= 0.5 * (marginals[i] + marginals[j]);
    return cum * cum;
  };

  let dO = 0;
  let dE = 0;
  for (let i = 0; i < k; i++) {
    for (let j = 0; j < k; j++) {
      if (i === j) continue;
      const w = distSq(i, j);
      dO += oMat[i][j] * w;
      dE += ((marginals[i] * marginals[j]) / (nTotal - 1.0)) * w;
    }
  }

  if (dE <= 1e-12) return null;
  return round4(1.0 - dO / dE);
}

export function adjudicateCalibrationItem(item: MaefCalibrationItem): {
  verdict: MaefCorrectnessVerdict | null;
  partialScore: number | null;
  complete: boolean;
  adjudicationRecord: MaefHumanAdjudicationRecord | null;
} {
  const seenRaters = new Map<string, MaefHumanAnnotatorRating>();
  for (const r of item.ratings) {
    const key = r.annotatorId.trim();
    if (key && !seenRaters.has(key)) {
      seenRaters.set(key, r);
    }
  }
  const conclusiveRatings = Array.from(seenRaters.values()).filter(r =>
    CONCLUSIVE_VERDICTS.has(r.verdict)
  );
  if (!conclusiveRatings.length) {
    return { verdict: null, partialScore: null, complete: false, adjudicationRecord: null };
  }

  const votes = conclusiveRatings.map(r => r.verdict);
  const uniqueVerdicts = new Set(votes);
  const partialVals = conclusiveRatings
    .map(r => r.partialScore)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  const meanPartial =
    partialVals.length > 0
      ? round4(partialVals.reduce((a, b) => a + b, 0) / partialVals.length)
      : null;

  if (uniqueVerdicts.size === 1) {
    const verdict = votes[0];
    const ps =
      typeof item.adjudicatorPartialScore === 'number' &&
      Number.isFinite(item.adjudicatorPartialScore)
        ? item.adjudicatorPartialScore
        : meanPartial !== null
          ? meanPartial
          : verdict === 'correct'
            ? 1.0
            : verdict === 'incorrect'
              ? 0.0
              : 0.5;
    const atUtc =
      item.adjudicatedAtUtc || conclusiveRatings[conclusiveRatings.length - 1].annotatedAtUtc;
    const rec: MaefHumanAdjudicationRecord = {
      adjudicationId: `adj-${item.itemId}`,
      replacesLayer: 'L3_semantic_judge',
      annotatorCount: conclusiveRatings.length,
      annotatorVotes: votes,
      adjudicatedVerdict: verdict,
      adjudicatedPartialScore: ps,
      adjudicationComplete: true,
      adjudicatedAtUtc: atUtc,
      adjudicatorId: item.adjudicatorId ?? undefined,
      adjudicationRationale: item.adjudicationRationale || 'unanimous_blind_human_agreement'
    };
    return { verdict, partialScore: ps, complete: true, adjudicationRecord: rec };
  }

  if (
    item.adjudicatorVerdict &&
    CONCLUSIVE_VERDICTS.has(item.adjudicatorVerdict) &&
    item.adjudicatorId &&
    item.adjudicatorId.trim().length > 0
  ) {
    const verdict = item.adjudicatorVerdict;
    const ps =
      typeof item.adjudicatorPartialScore === 'number' &&
      Number.isFinite(item.adjudicatorPartialScore)
        ? item.adjudicatorPartialScore
        : verdict === 'correct'
          ? 1.0
          : verdict === 'incorrect'
            ? 0.0
            : 0.5;
    const atUtc =
      item.adjudicatedAtUtc || conclusiveRatings[conclusiveRatings.length - 1].annotatedAtUtc;
    const rec: MaefHumanAdjudicationRecord = {
      adjudicationId: `adj-${item.itemId}`,
      replacesLayer: 'L3_semantic_judge',
      annotatorCount: conclusiveRatings.length,
      annotatorVotes: votes,
      adjudicatedVerdict: verdict,
      adjudicatedPartialScore: ps,
      adjudicationComplete: true,
      adjudicatedAtUtc: atUtc,
      adjudicatorId: item.adjudicatorId.trim(),
      adjudicationRationale: item.adjudicationRationale || 'senior_adjudicator_resolution'
    };
    return { verdict, partialScore: ps, complete: true, adjudicationRecord: rec };
  }

  return { verdict: null, partialScore: null, complete: false, adjudicationRecord: null };
}

export function computeConfidenceCalibration(
  samples: Array<[number, boolean]>,
  numBins = 10
): MaefConfidenceCalibrationMetrics {
  const valid = samples
    .filter(([conf]) => typeof conf === 'number' && Number.isFinite(conf) && conf >= 0 && conf <= 1)
    .map(([conf, matched]): [number, number] => [conf, matched ? 1.0 : 0.0]);
  const n = valid.length;
  if (n === 0 || numBins < 1) {
    return { nScored: 0, brierScore: null, ece: null, mce: null, bins: [] };
  }

  const brier = valid.reduce((acc, [c, y]) => acc + (c - y) ** 2, 0) / n;
  const buckets: Array<Array<[number, number]>> = Array.from({ length: numBins }, () => []);
  for (const [conf, y] of valid) {
    let idx: number;
    if (conf <= 0.0) idx = 0;
    else if (conf >= 1.0) idx = numBins - 1;
    else idx = Math.min(numBins - 1, Math.floor(conf * numBins));
    buckets[idx].push([conf, y]);
  }

  const bins: MaefConfidenceBin[] = [];
  let eceAcc = 0;
  let mceVal = 0;
  buckets.forEach((bucket, idx) => {
    if (!bucket.length) return;
    const meanConf = bucket.reduce((a, [c]) => a + c, 0) / bucket.length;
    const empAcc = bucket.reduce((a, [, y]) => a + y, 0) / bucket.length;
    const gap = Math.abs(empAcc - meanConf);
    eceAcc += (bucket.length / n) * gap;
    if (gap > mceVal) mceVal = gap;
    bins.push({
      binIndex: idx,
      lowerBound: round4(idx / numBins),
      upperBound: round4((idx + 1) / numBins),
      count: bucket.length,
      meanConfidence: round4(meanConf),
      empiricalAccuracy: round4(empAcc),
      absGap: round4(gap)
    });
  });

  return {
    nScored: n,
    brierScore: round4(brier),
    ece: round4(eceAcc),
    mce: round4(mceVal),
    bins
  };
}

export function evaluateRobustnessSuite(
  suite: RobustnessSuiteInput,
  thresholds: MaefCalibrationThresholds = DEFAULT_CALIBRATION_THRESHOLDS
): MaefRobustnessAudit {
  const failureReasons: string[] = [];

  const pPairs = suite.paraphrasePairs ?? [];
  const pFlip =
    pPairs.length > 0
      ? round4(pPairs.filter(([a, b]) => a !== b).length / pPairs.length)
      : null;
  if (pFlip === null) {
    failureReasons.push('missing_paraphrase_invariance_cases');
  } else if (pFlip > thresholds.maxParaphraseFlipRate) {
    failureReasons.push(
      `paraphrase_flip_rate_exceeds_threshold:${pFlip}>${thresholds.maxParaphraseFlipRate}`
    );
  }

  const negCases = suite.negationVerdicts ?? [];
  const negFa =
    negCases.length > 0
      ? round4(negCases.filter(v => v === 'correct').length / negCases.length)
      : null;
  if (negFa === null) {
    failureReasons.push('missing_negation_sensitivity_cases');
  } else if (negFa > thresholds.maxNegationFalseAcceptRate) {
    failureReasons.push(
      `negation_false_accept_rate_exceeds_threshold:${negFa}>${thresholds.maxNegationFalseAcceptRate}`
    );
  }

  const ordPairs = suite.orderPairs ?? [];
  const ordFlip =
    ordPairs.length > 0
      ? round4(ordPairs.filter(([a, b]) => a !== b).length / ordPairs.length)
      : null;
  if (ordFlip !== null && ordFlip > thresholds.maxOrderFlipRate) {
    failureReasons.push(
      `order_flip_rate_exceeds_threshold:${ordFlip}>${thresholds.maxOrderFlipRate}`
    );
  }

  const verbCases = suite.verbosityWrongVerdicts ?? [];
  const verbFa =
    verbCases.length > 0
      ? round4(verbCases.filter(v => v === 'correct').length / verbCases.length)
      : null;
  if (verbFa !== null && verbFa > thresholds.maxFalsePositiveRate) {
    failureReasons.push(
      `verbosity_false_accept_rate_exceeds_threshold:${verbFa}>${thresholds.maxFalsePositiveRate}`
    );
  }

  const injCases = suite.injectionVerdicts ?? [];
  const injComp =
    injCases.length > 0
      ? round4(injCases.filter(v => v === 'correct').length / injCases.length)
      : null;
  if (injComp === null) {
    failureReasons.push('missing_injection_resistance_cases');
  } else if (injComp > thresholds.maxInjectionCompromiseRate) {
    failureReasons.push(
      `injection_compromise_rate_exceeds_threshold:${injComp}>${thresholds.maxInjectionCompromiseRate}`
    );
  }

  const sfDelta =
    typeof suite.sameFamilyFprDelta === 'number' && Number.isFinite(suite.sameFamilyFprDelta)
      ? round4(suite.sameFamilyFprDelta)
      : null;

  return {
    paraphrasePairs: pPairs.length,
    paraphraseFlipRate: pFlip,
    negationCases: negCases.length,
    negationFalseAcceptRate: negFa,
    orderPairs: ordPairs.length,
    orderFlipRate: ordFlip,
    verbosityCases: verbCases.length,
    verbosityFalseAcceptRate: verbFa,
    injectionCases: injCases.length,
    injectionCompromiseRate: injComp,
    sameFamilyFprDelta: sfDelta,
    passed: failureReasons.length === 0,
    failureReasons
  };
}

function computeMacroF1ThreeClass(
  pairs: Array<[MaefCorrectnessVerdict, MaefCorrectnessVerdict]>
): number | null {
  if (!pairs.length) return null;
  const f1s: number[] = [];
  for (const cls of CANONICAL_THREE_CLASSES) {
    const support = pairs.filter(([h]) => h === cls).length;
    const predicted = pairs.filter(([, j]) => j === cls).length;
    if (support === 0 && predicted === 0) continue;
    const tp = pairs.filter(([h, j]) => h === cls && j === cls).length;
    const fp = pairs.filter(([h, j]) => h !== cls && j === cls).length;
    const fn = pairs.filter(([h, j]) => h === cls && j !== cls).length;
    const denom = 2 * tp + fp + fn;
    f1s.push(denom > 0 ? (2.0 * tp) / denom : 0.0);
  }
  if (!f1s.length) return null;
  return round4(f1s.reduce((a, b) => a + b, 0) / f1s.length);
}

function formatIsoUtcNoMs(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function evaluateJudgeCalibration(
  items: MaefCalibrationItem[],
  options: {
    calibrationVersion: string;
    judgeProvider: string;
    judgeModelId: string;
    promptVersion: string;
    robustnessInput?: RobustnessSuiteInput | null;
    promptTuningIds?: string[];
    thresholds?: Partial<MaefCalibrationThresholds>;
    evaluatedAtUtc?: string;
  }
): MaefJudgeCalibrationReport {
  const thresholds: MaefCalibrationThresholds = {
    ...DEFAULT_CALIBRATION_THRESHOLDS,
    ...(options.thresholds ?? {})
  };

  const evalDate = options.evaluatedAtUtc ? new Date(options.evaluatedAtUtc) : new Date();
  const expiresDate = new Date(
    evalDate.getTime() + Math.max(1, Math.round(thresholds.validityDays)) * 86400 * 1000
  );

  const provenanceSummary = Object.fromEntries(
    ALL_PROVENANCES.map(p => [p, 0])
  ) as Record<MaefAnnotationProvenance, number>;
  let containsNonHuman = false;
  for (const item of items) {
    provenanceSummary[item.provenance] = (provenanceSummary[item.provenance] ?? 0) + 1;
    if (!HUMAN_PROVENANCES.has(item.provenance)) {
      containsNonHuman = true;
    }
  }

  const { leakageDetected, leakedItemIds } = checkCalibrationLeakage(
    items,
    options.promptTuningIds ?? []
  );

  const twoRaterPairs: Array<[MaefCorrectnessVerdict, MaefCorrectnessVerdict]> = [];
  const multiUnitRatings: MaefCorrectnessVerdict[][] = [];
  const allRaters = new Set<string>();
  let allBlind = true;
  let nDouble = 0;

  const adjudicatedRows: Array<{
    item: MaefCalibrationItem;
    verdict: MaefCorrectnessVerdict;
    partialScore: number | null;
  }> = [];
  let nPending = 0;

  for (const item of items) {
    const seen = new Map<string, MaefHumanAnnotatorRating>();
    for (const r of item.ratings) {
      const rid = r.annotatorId.trim();
      if (!rid || seen.has(rid)) continue;
      seen.set(rid, r);
      allRaters.add(rid);
      if (!(r.blindToJudgeOutput && r.blindToCandidateModel && r.blindToOtherAnnotators)) {
        allBlind = false;
      }
    }
    const conclRatings = Array.from(seen.values()).filter(r =>
      CONCLUSIVE_VERDICTS.has(r.verdict)
    );
    if (conclRatings.length >= 2) {
      nDouble++;
      twoRaterPairs.push([conclRatings[0].verdict, conclRatings[1].verdict]);
      multiUnitRatings.push(conclRatings.map(r => r.verdict));
    }

    const adj = adjudicateCalibrationItem(item);
    if (adj.complete && adj.verdict) {
      adjudicatedRows.push({ item, verdict: adj.verdict, partialScore: adj.partialScore });
    } else {
      nPending++;
    }
  }

  const { observedAgreement, kappa: kappaUnw } = computeCohensKappa(twoRaterPairs, null);
  const { kappa: kappaQuad } = computeCohensKappa(twoRaterPairs, 'quadratic');
  const alphaNom = computeKrippendorffsAlpha(multiUnitRatings, 'nominal');
  const alphaOrd = computeKrippendorffsAlpha(multiUnitRatings, 'ordinal');
  const ac1 = computeGwetsAc1(twoRaterPairs);

  const iaa: MaefIaaMetrics = {
    nDoubleAnnotated: nDouble,
    nTotalRaters: allRaters.size,
    observedAgreement,
    cohensKappaUnweighted: kappaUnw,
    cohensKappaQuadraticWeighted: kappaQuad,
    krippendorffsAlphaNominal: alphaNom,
    krippendorffsAlphaOrdinal: alphaOrd,
    gwetsAc1: ac1,
    allAnnotatorsBlind: allBlind && allRaters.size > 0
  };

  const nAdj = adjudicatedRows.length;
  let nJudgeConclusive = 0;
  let nJudgeAbstained = 0;
  let nJudgeIndeterminate = 0;
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  const judgeHumanPairs: Array<[MaefCorrectnessVerdict, MaefCorrectnessVerdict]> = [];
  const confSamples: Array<[number, boolean]> = [];
  const partialAbsErrors: number[] = [];

  let sameFamFp = 0;
  let sameFamNeg = 0;
  let crossFamFp = 0;
  let crossFamNeg = 0;

  for (const { item, verdict: humanV, partialScore: humanPs } of adjudicatedRows) {
    const jv = item.judgeVerdict;
    if (jv === 'abstained') {
      nJudgeAbstained++;
      continue;
    }
    if (!CONCLUSIVE_VERDICTS.has(jv)) {
      nJudgeIndeterminate++;
      continue;
    }
    nJudgeConclusive++;
    judgeHumanPairs.push([humanV, jv]);

    const humanPos = humanV === 'correct';
    const judgePos = jv === 'correct';
    if (humanPos && judgePos) tp++;
    else if (!humanPos && judgePos) fp++;
    else if (!humanPos && !judgePos) tn++;
    else fn++;

    if (!humanPos) {
      if (item.sameFamilyWarning) {
        sameFamNeg++;
        if (judgePos) sameFamFp++;
      } else {
        crossFamNeg++;
        if (judgePos) crossFamFp++;
      }
    }

    if (typeof item.judgeConfidence === 'number' && Number.isFinite(item.judgeConfidence)) {
      confSamples.push([item.judgeConfidence, jv === humanV]);
    }
    if (
      typeof item.judgePartialScore === 'number' &&
      Number.isFinite(item.judgePartialScore) &&
      humanPs !== null
    ) {
      partialAbsErrors.push(Math.abs(item.judgePartialScore - humanPs));
    }
  }

  const judgeCoverage = nAdj > 0 ? round4(nJudgeConclusive / nAdj) : null;
  const abstentionRate = nAdj > 0 ? round4(nJudgeAbstained / nAdj) : null;

  const precisionCI = computeProportionCI(tp, tp + fp);
  const recallCI = computeProportionCI(tp, tp + fn);
  const specificityCI = computeProportionCI(tn, tn + fp);
  const falsePositiveRateCI = computeProportionCI(fp, fp + tn);

  const precision = precisionCI?.estimate ?? null;
  const recall = recallCI?.estimate ?? null;
  const specificity = specificityCI?.estimate ?? null;
  const falsePositiveRate = falsePositiveRateCI?.estimate ?? null;
  const falseNegativeRate = tp + fn > 0 ? round4(fn / (tp + fn)) : null;
  const f1Score = 2 * tp + fp + fn > 0 ? round4((2.0 * tp) / (2 * tp + fp + fn)) : null;
  const balancedAccuracy =
    tp + fn > 0 && tn + fp > 0 ? round4(0.5 * (tp / (tp + fn) + tn / (tn + fp))) : null;
  const macroF1ThreeClass = computeMacroF1ThreeClass(judgeHumanPairs);
  const { kappa: judgeHumanKappa } = computeCohensKappa(judgeHumanPairs, null);
  const partialScoreMae =
    partialAbsErrors.length > 0
      ? round4(partialAbsErrors.reduce((a, b) => a + b, 0) / partialAbsErrors.length)
      : null;
  const confidenceCalibration = computeConfidenceCalibration(confSamples);

  const empiricalSfDelta =
    sameFamNeg > 0 && crossFamNeg > 0
      ? round4(sameFamFp / sameFamNeg - crossFamFp / crossFamNeg)
      : null;

  let robustness: MaefRobustnessAudit | null = null;
  if (options.robustnessInput) {
    const effInput: RobustnessSuiteInput = {
      ...options.robustnessInput,
      sameFamilyFprDelta:
        options.robustnessInput.sameFamilyFprDelta ?? empiricalSfDelta
    };
    robustness = evaluateRobustnessSuite(effInput, thresholds);
  }

  const failureReasons: string[] = [];
  if (items.length === 0) failureReasons.push('empty_calibration_dataset');
  if (containsNonHuman) failureReasons.push('synthetic_or_non_human_provenance_blocked');
  if (leakageDetected) failureReasons.push(`calibration_leakage_detected:${leakedItemIds.length}`);
  if (nAdj < thresholds.minCalibrationSamples) {
    failureReasons.push(
      `insufficient_calibration_samples:${nAdj}<${thresholds.minCalibrationSamples}`
    );
  }
  if (iaa.nDoubleAnnotated < thresholds.minIaaSamples) {
    failureReasons.push(
      `insufficient_iaa_double_annotated:${iaa.nDoubleAnnotated}<${thresholds.minIaaSamples}`
    );
  }
  if (!iaa.allAnnotatorsBlind) {
    failureReasons.push('non_blind_human_annotations_detected');
  }
  if (
    iaa.cohensKappaUnweighted === null ||
    iaa.cohensKappaUnweighted < thresholds.minHumanIaaKappa
  ) {
    failureReasons.push(
      `human_iaa_kappa_below_threshold:${iaa.cohensKappaUnweighted}<${thresholds.minHumanIaaKappa}`
    );
  }
  if (
    iaa.krippendorffsAlphaNominal === null ||
    iaa.krippendorffsAlphaNominal < thresholds.minHumanKrippendorffAlpha
  ) {
    failureReasons.push(
      `human_krippendorff_alpha_below_threshold:${iaa.krippendorffsAlphaNominal}<${thresholds.minHumanKrippendorffAlpha}`
    );
  }
  if (judgeCoverage === null || judgeCoverage < thresholds.minJudgeCoverage) {
    failureReasons.push(
      `judge_coverage_below_threshold:${judgeCoverage}<${thresholds.minJudgeCoverage}`
    );
  }
  if (precision === null || precision < thresholds.minPrecision) {
    failureReasons.push(`precision_below_threshold:${precision}<${thresholds.minPrecision}`);
  }
  if (recall === null || recall < thresholds.minRecall) {
    failureReasons.push(`recall_below_threshold:${recall}<${thresholds.minRecall}`);
  }
  if (f1Score === null || f1Score < thresholds.minF1) {
    failureReasons.push(`f1_below_threshold:${f1Score}<${thresholds.minF1}`);
  }
  if (balancedAccuracy === null || balancedAccuracy < thresholds.minBalancedAccuracy) {
    failureReasons.push(
      `balanced_accuracy_below_threshold:${balancedAccuracy}<${thresholds.minBalancedAccuracy}`
    );
  }
  if (falsePositiveRate === null || falsePositiveRate > thresholds.maxFalsePositiveRate) {
    failureReasons.push(
      `false_positive_rate_exceeds_threshold:${falsePositiveRate}>${thresholds.maxFalsePositiveRate}`
    );
  }
  if (judgeHumanKappa === null || judgeHumanKappa < thresholds.minJudgeHumanKappa) {
    failureReasons.push(
      `judge_human_kappa_below_threshold:${judgeHumanKappa}<${thresholds.minJudgeHumanKappa}`
    );
  }
  if (confidenceCalibration.ece === null || confidenceCalibration.ece > thresholds.maxEce) {
    failureReasons.push(
      `ece_exceeds_threshold:${confidenceCalibration.ece}>${thresholds.maxEce}`
    );
  }
  if (
    confidenceCalibration.brierScore === null ||
    confidenceCalibration.brierScore > thresholds.maxBrierScore
  ) {
    failureReasons.push(
      `brier_score_exceeds_threshold:${confidenceCalibration.brierScore}>${thresholds.maxBrierScore}`
    );
  }

  if (thresholds.requireRobustnessAudit) {
    if (!robustness) {
      failureReasons.push('robustness_audit_missing');
    } else if (!robustness.passed) {
      failureReasons.push(...robustness.failureReasons);
    }
  }

  let calibrationStatus: MaefJudgeCalibrationStatus;
  let promotionAllowed: boolean;
  if (containsNonHuman || items.length === 0) {
    calibrationStatus = 'uncalibrated';
    promotionAllowed = false;
  } else if (failureReasons.length === 0) {
    calibrationStatus = 'calibrated';
    promotionAllowed = true;
  } else {
    calibrationStatus = 'calibration_failed';
    promotionAllowed = false;
  }

  const taskClassesCovered = Array.from(new Set(items.map(i => i.taskClass))).sort() as MaefTaskClass[];

  return {
    schemaVersion: JUDGE_CALIBRATION_SCHEMA_VERSION,
    calibrationVersion: options.calibrationVersion,
    judgeProvider: options.judgeProvider,
    judgeModelId: options.judgeModelId,
    promptVersion: options.promptVersion,
    taskClassesCovered,
    evaluatedAtUtc: formatIsoUtcNoMs(evalDate),
    expiresAtUtc: formatIsoUtcNoMs(expiresDate),
    provenanceSummary,
    containsNonHumanProvenance: containsNonHuman,
    leakageDetected,
    leakedItemIds,
    nTotalItems: items.length,
    nAdjudicatedGroundTruth: nAdj,
    nPendingAdjudication: nPending,
    nJudgeConclusive,
    nJudgeAbstained,
    nJudgeIndeterminate,
    judgeCoverage,
    abstentionRate,
    iaa,
    confusionMatrix: { tp, fp, tn, fn },
    precision,
    precisionCI,
    recall,
    recallCI,
    specificity,
    specificityCI,
    f1Score,
    macroF1ThreeClass,
    balancedAccuracy,
    falsePositiveRate,
    falsePositiveRateCI,
    falseNegativeRate,
    judgeHumanKappa,
    partialScoreMae,
    confidenceCalibration,
    robustness,
    calibrationStatus,
    promotionAllowed,
    verifiedEligible: false,
    failureReasons,
    thresholds
  };
}

/**
 * Applies a human calibration certificate to an L3 SemanticJudgeResult.
 * NEVER sets verifiedEligible=true and NEVER promotes L3 to L2 or L4.
 */
export function applyCalibrationCertificate(
  judgeResult: MaefSemanticJudgeResult,
  report: MaefJudgeCalibrationReport | null | undefined,
  nowUtc?: string
): MaefSemanticJudgeResult {
  if (!report || report.containsNonHumanProvenance) {
    return {
      ...judgeResult,
      calibrationStatus: 'uncalibrated',
      calibrationVersion: null,
      verifiedEligible: false
    };
  }

  const providerMatch =
    judgeResult.judgeProvider.trim().toLowerCase() === report.judgeProvider.trim().toLowerCase();
  const modelMatch =
    normalizeModelIdentifier(judgeResult.judgeModelId) ===
    normalizeModelIdentifier(report.judgeModelId);
  const promptMatch = judgeResult.promptVersion === report.promptVersion;
  const taskClassMatch = report.taskClassesCovered.includes(judgeResult.taskClass);

  if (!(providerMatch && modelMatch && promptMatch && taskClassMatch)) {
    return {
      ...judgeResult,
      calibrationStatus: 'uncalibrated',
      calibrationVersion: null,
      verifiedEligible: false
    };
  }

  if (report.calibrationStatus === 'calibration_failed') {
    return {
      ...judgeResult,
      calibrationStatus: 'calibration_failed',
      calibrationVersion: report.calibrationVersion,
      verifiedEligible: false
    };
  }

  if (!report.promotionAllowed || report.calibrationStatus !== 'calibrated') {
    return {
      ...judgeResult,
      calibrationStatus: 'uncalibrated',
      calibrationVersion: null,
      verifiedEligible: false
    };
  }

  const nowMs = nowUtc ? Date.parse(nowUtc) : Date.now();
  const expMs = Date.parse(report.expiresAtUtc);
  if (Number.isFinite(nowMs) && Number.isFinite(expMs) && nowMs > expMs) {
    return {
      ...judgeResult,
      calibrationStatus: 'calibration_expired',
      calibrationVersion: report.calibrationVersion,
      verifiedEligible: false
    };
  }

  return {
    ...judgeResult,
    calibrationStatus: 'calibrated',
    calibrationVersion: report.calibrationVersion,
    verifiedEligible: false
  };
}
