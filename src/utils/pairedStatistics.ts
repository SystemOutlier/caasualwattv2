import {
  BootstrapInterval,
  MaefJudgeCalibrationStatus,
  MaefParetoEvaluationLayer,
  McNemarExactResult,
  PairedComparison,
  PairedTaskObservation,
} from '../types';

const VALID_PAIRED_LAYERS = new Set<MaefParetoEvaluationLayer>([
  'L2_deterministic',
  'L4_human_adjudicated',
  'verified_L2_L4',
  'L3_semantic_judge',
]);

const VERIFIED_PAIRED_LAYERS = new Set<MaefParetoEvaluationLayer>([
  'L2_deterministic',
  'L4_human_adjudicated',
  'verified_L2_L4',
]);

const VALID_CALIBRATION_STATUSES = new Set<MaefJudgeCalibrationStatus>([
  'uncalibrated',
  'calibrated',
  'calibration_failed',
  'calibration_expired',
]);

// Lanczos log-gamma approximation (accurate to ~1e-13, matching math.lgamma for exact McNemar)
function logGamma(z: number): number {
  const g = 7;
  const p = [
    0.99999999999980993,
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  const zm1 = z - 1;
  let x = p[0];
  for (let i = 1; i < g + 2; i += 1) {
    x += p[i] / (zm1 + i);
  }
  const t = zm1 + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (zm1 + 0.5) * Math.log(t) - t + Math.log(x);
}

function logBinomPmfHalf(n: number, k: number): number {
  return logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1) - n * Math.LN2;
}

// Deterministic Mulberry32 PRNG for reproducible task-cluster bootstrap
function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function computeExactMcNemarTest(
  candidateRows: PairedTaskObservation[],
  referenceRows: PairedTaskObservation[],
  hasRepeatedReplicates = false
): McNemarExactResult {
  if (candidateRows.length !== referenceRows.length) {
    throw new Error('candidateRows and referenceRows must have equal length');
  }

  let a = 0; // both correct
  let b = 0; // candidate only correct
  let c = 0; // reference only correct
  let d = 0; // both incorrect

  for (let i = 0; i < candidateRows.length; i += 1) {
    const cVal = candidateRows[i].correct;
    const rVal = referenceRows[i].correct;
    if (cVal === null || rVal === null) continue;
    if (cVal && rVal) a += 1;
    else if (cVal && !rVal) b += 1;
    else if (!cVal && rVal) c += 1;
    else d += 1;
  }

  const nPairedScored = a + b + c + d;
  const discordant = b + c;
  const noteParts: string[] = [];
  if (hasRepeatedReplicates) {
    noteParts.push('multiple_replicates_per_task_use_cluster_bootstrap_as_primary');
  }

  if (nPairedScored === 0) {
    noteParts.push('no_paired_scored_observations');
    return {
      nPairedScored: 0,
      nBothCorrect: 0,
      nCandidateOnlyCorrect: 0,
      nReferenceOnlyCorrect: 0,
      nBothIncorrect: 0,
      discordantPairs: 0,
      exactPValue: null,
      midPValue: null,
      oddsRatio: null,
      oddsRatioUndefinedReason: 'no_paired_scored_observations',
      hasRepeatedReplicates,
      unitOfAnalysis: 'paired_task_replicate',
      isConfirmatory: false,
      suppressionReason: 'no_paired_scored_observations',
      note: noteParts.join(';'),
    };
  }

  if (hasRepeatedReplicates) {
    return {
      nPairedScored,
      nBothCorrect: a,
      nCandidateOnlyCorrect: b,
      nReferenceOnlyCorrect: c,
      nBothIncorrect: d,
      discordantPairs: discordant,
      exactPValue: null,
      midPValue: null,
      oddsRatio: null,
      oddsRatioUndefinedReason: 'suppressed_due_to_repeated_replicates_per_task',
      hasRepeatedReplicates: true,
      unitOfAnalysis: 'paired_task_replicate',
      isConfirmatory: false,
      suppressionReason:
        'multiple_replicates_per_task_violate_independence_use_task_cluster_bootstrap',
      note: noteParts.join(';'),
    };
  }

  if (discordant === 0) {
    noteParts.push('no_discordant_pairs');
    return {
      nPairedScored,
      nBothCorrect: a,
      nCandidateOnlyCorrect: 0,
      nReferenceOnlyCorrect: 0,
      nBothIncorrect: d,
      discordantPairs: 0,
      exactPValue: 1.0,
      midPValue: 1.0,
      oddsRatio: null,
      oddsRatioUndefinedReason: 'no_discordant_pairs',
      hasRepeatedReplicates: false,
      unitOfAnalysis: 'paired_task_replicate',
      isConfirmatory: true,
      suppressionReason: null,
      note: noteParts.join(';'),
    };
  }

  const k = Math.min(b, c);
  let lowerTail = 0;
  for (let i = 0; i <= k; i += 1) {
    lowerTail += Math.exp(logBinomPmfHalf(discordant, i));
  }
  const exactPValue = Math.min(1.0, 2.0 * lowerTail);

  let midPValue = 1.0;
  if (b !== c) {
    let strictTail = 0;
    for (let i = 0; i < k; i += 1) {
      strictTail += Math.exp(logBinomPmfHalf(discordant, i));
    }
    const pmfK = Math.exp(logBinomPmfHalf(discordant, k));
    midPValue = Math.min(1.0, 2.0 * strictTail + pmfK);
  }

  const oddsRatio = c > 0 ? b / c : null;
  const oddsRatioUndefinedReason = c > 0 ? null : 'zero_reference_only_discordant_pairs';

  return {
    nPairedScored,
    nBothCorrect: a,
    nCandidateOnlyCorrect: b,
    nReferenceOnlyCorrect: c,
    nBothIncorrect: d,
    discordantPairs: discordant,
    exactPValue,
    midPValue,
    oddsRatio,
    oddsRatioUndefinedReason,
    hasRepeatedReplicates: false,
    unitOfAnalysis: 'paired_task_replicate',
    isConfirmatory: true,
    suppressionReason: null,
    note: noteParts.length > 0 ? noteParts.join(';') : null,
  };
}

interface MetricBundle {
  accuracyScored: number | null;
  accuracyAll: number | null;
  scoringCoverage: number;
  meanEnergy: number | null;
  ecpc: number | null;
  partialScore: number | null;
}

function computeRowMetrics(rows: PairedTaskObservation[]): MetricBundle {
  const attempts = rows.length;
  let correct = 0;
  let scored = 0;
  let totalEnergy = 0;
  let partialSum = 0;
  let partialCount = 0;

  for (const row of rows) {
    if (row.correct === true) correct += 1;
    if (row.correct !== null) scored += 1;
    totalEnergy += row.energyJ;
    if (row.partialScore !== null && row.partialScore !== undefined) {
      partialSum += row.partialScore;
      partialCount += 1;
    }
  }

  return {
    accuracyScored: scored > 0 ? correct / scored : null,
    accuracyAll: attempts > 0 ? correct / attempts : null,
    scoringCoverage: attempts > 0 ? scored / attempts : 0,
    meanEnergy: attempts > 0 ? totalEnergy / attempts : null,
    ecpc: correct > 0 ? totalEnergy / correct : null,
    partialScore: partialCount > 0 ? partialSum / partialCount : null,
  };
}

export interface ComparePairedOptions {
  candidateId: string;
  referenceId: string;
  seed?: number;
  resamples?: number;
  undefinedEcpcTolerance?: number;
  allowUncalibratedSemantic?: boolean;
}

export function comparePairedCandidates(
  observations: PairedTaskObservation[],
  options: ComparePairedOptions
): PairedComparison {
  const {
    candidateId,
    referenceId,
    seed = 20261202,
    resamples = 4000,
    undefinedEcpcTolerance = 0.05,
    allowUncalibratedSemantic = false,
  } = options;

  if (candidateId === referenceId) {
    throw new Error('candidateId and referenceId must differ');
  }
  if (!Number.isInteger(resamples) || resamples < 100) {
    throw new Error('resamples must be an integer >= 100');
  }
  if (!Number.isFinite(undefinedEcpcTolerance) || undefinedEcpcTolerance < 0 || undefinedEcpcTolerance >= 1) {
    throw new Error('undefinedEcpcTolerance must be in [0, 1)');
  }

  const normalized: PairedTaskObservation[] = observations.map(row => {
    for (const [k, v] of [
      ['candidateId', row.candidateId],
      ['taskId', row.taskId],
      ['replicateId', row.replicateId],
      ['energyMethod', row.energyMethod],
      ['energyDomain', row.energyDomain],
    ] as const) {
      if (typeof v !== 'string' || !v.trim()) {
        throw new Error(`${k} is required`);
      }
    }
    if (row.correct !== null && typeof row.correct !== 'boolean') {
      throw new Error('correct must be boolean or null');
    }
    if (!Number.isFinite(row.energyJ) || row.energyJ < 0) {
      throw new Error('energyJ must be finite and non-negative');
    }
    const evaluationLayer: MaefParetoEvaluationLayer = row.evaluationLayer ?? 'L2_deterministic';
    if (!VALID_PAIRED_LAYERS.has(evaluationLayer)) {
      throw new Error(`Invalid evaluationLayer: ${evaluationLayer}`);
    }
    let judgeCalibrationStatus: MaefJudgeCalibrationStatus | null = row.judgeCalibrationStatus ?? null;
    if (evaluationLayer === 'L3_semantic_judge') {
      judgeCalibrationStatus = judgeCalibrationStatus ?? 'uncalibrated';
      if (!VALID_CALIBRATION_STATUSES.has(judgeCalibrationStatus)) {
        throw new Error(`Invalid judgeCalibrationStatus: ${judgeCalibrationStatus}`);
      }
    } else if (judgeCalibrationStatus !== null && !VALID_CALIBRATION_STATUSES.has(judgeCalibrationStatus)) {
      throw new Error(`Invalid judgeCalibrationStatus: ${judgeCalibrationStatus}`);
    }
    if (row.partialScore !== undefined && row.partialScore !== null) {
      if (!Number.isFinite(row.partialScore) || row.partialScore < 0 || row.partialScore > 1) {
        throw new Error('partialScore must be finite and in [0, 1]');
      }
    }
    return {
      ...row,
      evaluationLayer,
      judgeCalibrationStatus,
      partialScore: row.partialScore ?? null,
    };
  });

  const selected = normalized.filter(r => r.candidateId === candidateId || r.candidateId === referenceId);
  if (selected.length === 0) {
    throw new Error('no observations for requested candidates');
  }
  if (selected.length !== normalized.length) {
    throw new Error('observations contain candidates outside the requested pair');
  }

  const energyIdentities = new Set(selected.map(r => `${r.energyMethod}::${r.energyDomain}`));
  if (energyIdentities.size !== 1) {
    throw new Error('paired candidates must use one energy method and domain');
  }

  const layerIdentities = new Set(
    selected.map(r => `${r.evaluationLayer}::${r.judgeCalibrationStatus ?? 'none'}`)
  );
  if (layerIdentities.size !== 1) {
    throw new Error(
      'paired candidates must share one evaluationLayer and judgeCalibrationStatus (cannot mix L2/L4 verified layers with L3 semantic judge or different calibration states)'
    );
  }

  const evaluationLayer = selected[0].evaluationLayer!;
  const judgeCalibrationStatus = selected[0].judgeCalibrationStatus ?? null;
  if (
    evaluationLayer === 'L3_semantic_judge' &&
    judgeCalibrationStatus !== 'calibrated' &&
    !allowUncalibratedSemantic
  ) {
    throw new Error(
      'uncalibrated L3_semantic_judge paired comparisons are blocked by default; set allowUncalibratedSemantic=true for exploratory non-verified analysis'
    );
  }
  const isVerifiedComparison = VERIFIED_PAIRED_LAYERS.has(evaluationLayer);

  const uniqueKeys = new Set<string>();
  const byCandidate: Record<string, Map<string, Map<string, PairedTaskObservation>>> = {
    [candidateId]: new Map(),
    [referenceId]: new Map(),
  };

  for (const row of selected) {
    const key = `${row.candidateId}::${row.taskId}::${row.replicateId}`;
    if (uniqueKeys.has(key)) {
      throw new Error('candidate/task/replicate observations must be unique');
    }
    uniqueKeys.add(key);
    const taskMap = byCandidate[row.candidateId];
    if (!taskMap.has(row.taskId)) taskMap.set(row.taskId, new Map());
    taskMap.get(row.taskId)!.set(row.replicateId, row);
  }

  const candidateTasks = byCandidate[candidateId];
  const referenceTasks = byCandidate[referenceId];
  const taskIds = Array.from(candidateTasks.keys()).sort();
  const refTaskIds = Array.from(referenceTasks.keys()).sort();
  if (taskIds.length === 0 || taskIds.length !== refTaskIds.length || taskIds.some((t, i) => t !== refTaskIds[i])) {
    throw new Error('candidates must have exactly the same paired task IDs');
  }

  let hasRepeatedReplicates = false;
  const candidateRows: PairedTaskObservation[] = [];
  const referenceRows: PairedTaskObservation[] = [];

  for (const taskId of taskIds) {
    const cReps = Array.from(candidateTasks.get(taskId)!.keys()).sort();
    const rReps = Array.from(referenceTasks.get(taskId)!.keys()).sort();
    if (cReps.length !== rReps.length || cReps.some((r, i) => r !== rReps[i])) {
      throw new Error(`replicate IDs are not paired for task '${taskId}'`);
    }
    if (cReps.length > 1) hasRepeatedReplicates = true;
    for (const repId of cReps) {
      candidateRows.push(candidateTasks.get(taskId)!.get(repId)!);
      referenceRows.push(referenceTasks.get(taskId)!.get(repId)!);
    }
  }

  const cm = computeRowMetrics(candidateRows);
  const rm = computeRowMetrics(referenceRows);
  const mcnemarExact = computeExactMcNemarTest(candidateRows, referenceRows, hasRepeatedReplicates);

  const metricKeys: Array<keyof MetricBundle> = [
    'accuracyScored',
    'accuracyAll',
    'scoringCoverage',
    'meanEnergy',
    'ecpc',
    'partialScore',
  ];
  const distributions: Record<keyof MetricBundle, number[]> = {
    accuracyScored: [],
    accuracyAll: [],
    scoringCoverage: [],
    meanEnergy: [],
    ecpc: [],
    partialScore: [],
  };

  const rng = createMulberry32(seed);
  const nTasks = taskIds.length;
  for (let b = 0; b < resamples; b += 1) {
    const cSample: PairedTaskObservation[] = [];
    const rSample: PairedTaskObservation[] = [];
    for (let i = 0; i < nTasks; i += 1) {
      const t = taskIds[Math.floor(rng() * nTasks)];
      const cRepMap = candidateTasks.get(t)!;
      const rRepMap = referenceTasks.get(t)!;
      const repIds = Array.from(cRepMap.keys()).sort();
      for (const repId of repIds) {
        cSample.push(cRepMap.get(repId)!);
        rSample.push(rRepMap.get(repId)!);
      }
    }
    const cBoot = computeRowMetrics(cSample);
    const rBoot = computeRowMetrics(rSample);
    for (const name of metricKeys) {
      const cv = cBoot[name];
      const rv = rBoot[name];
      if (cv === null || rv === null) continue;
      distributions[name].push(cv - rv);
    }
  }

  const buildInterval = (name: keyof MetricBundle): BootstrapInterval => {
    const values = distributions[name].slice().sort((x, y) => x - y);
    const invalid = resamples - values.length;
    const undefinedFraction = invalid / resamples;
    if (values.length === 0) {
      return {
        lower: null,
        upper: null,
        validResamples: 0,
        totalResamples: resamples,
        undefinedFraction,
        reason: 'no_valid_bootstrap_resamples',
      };
    }
    if (undefinedFraction > undefinedEcpcTolerance) {
      return {
        lower: null,
        upper: null,
        validResamples: values.length,
        totalResamples: resamples,
        undefinedFraction,
        reason:
          name === 'ecpc'
            ? 'undefined_ecpc_resamples_exceed_tolerance'
            : 'undefined_resamples_exceed_tolerance',
      };
    }
    const lo = values[Math.max(0, Math.ceil(0.025 * values.length) - 1)];
    const hi = values[Math.max(0, Math.ceil(0.975 * values.length) - 1)];
    return {
      lower: lo,
      upper: hi,
      validResamples: values.length,
      totalResamples: resamples,
      undefinedFraction,
      reason: null,
    };
  };

  const diff = (a: number | null, b: number | null): number | null =>
    a !== null && b !== null ? a - b : null;

  return {
    candidateId,
    referenceId,
    taskClusters: taskIds.length,
    candidateAccuracyScored: cm.accuracyScored,
    referenceAccuracyScored: rm.accuracyScored,
    accuracyScoredDifference: diff(cm.accuracyScored, rm.accuracyScored),
    accuracyScoredDifferenceCI95: buildInterval('accuracyScored'),
    candidateScoringCoverage: cm.scoringCoverage,
    referenceScoringCoverage: rm.scoringCoverage,
    scoringCoverageDifference: cm.scoringCoverage - rm.scoringCoverage,
    candidateAccuracyAllAttempts: cm.accuracyAll,
    referenceAccuracyAllAttempts: rm.accuracyAll,
    accuracyAllAttemptsDifference: diff(cm.accuracyAll, rm.accuracyAll),
    accuracyAllAttemptsDifferenceCI95: buildInterval('accuracyAll'),
    candidateMeanEnergyPerAttemptJ: cm.meanEnergy ?? 0,
    referenceMeanEnergyPerAttemptJ: rm.meanEnergy ?? 0,
    meanEnergyDifferenceJ: (cm.meanEnergy ?? 0) - (rm.meanEnergy ?? 0),
    meanEnergyDifferenceCI95: buildInterval('meanEnergy'),
    candidateEnergyPerCorrectJ: cm.ecpc,
    referenceEnergyPerCorrectJ: rm.ecpc,
    energyPerCorrectDifferenceJ: diff(cm.ecpc, rm.ecpc),
    energyPerCorrectDifferenceCI95: buildInterval('ecpc'),
    seed,
    resamples,
    intervalMethod: 'percentile_task_cluster_bootstrap_95',
    evaluationLayer,
    judgeCalibrationStatus,
    isVerifiedComparison,
    mcnemarExact,
    primaryConfirmatoryMethod: hasRepeatedReplicates
      ? 'task_cluster_bootstrap'
      : 'task_cluster_bootstrap_and_exact_mcnemar',
    candidateMeanPartialScore: cm.partialScore,
    referenceMeanPartialScore: rm.partialScore,
    partialScoreDifference: diff(cm.partialScore, rm.partialScore),
    partialScoreDifferenceCI95: buildInterval('partialScore'),
  };
}
