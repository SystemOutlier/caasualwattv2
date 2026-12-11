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
  IncrementalUncertaintyBudget,
  NetworkModelFamily,
  NetworkPowerModelParams,
  NetworkProfileDescriptor,
  NetworkProfileId,
  NetworkTemporalStatus,
  TestTaskItem,
  TypedEnergyEstimand,
  UncertaintySemantics,
  IncrementalSignalStatus,
  MaefBatchSummary,
  MaefComplianceDetails,
  MaefConstraintResult,
  MaefConstraintSpec,
  MaefCorrectnessVerdict,
  MaefEvaluationLayer,
  MaefJudgeCalibrationStatus,
  MaefOriginEvaluations,
  MaefParetoEvaluationLayer,
  MaefProportionCI,
  MaefTaskClass,
  InferencePhase,
  PhaseBreakdownSummary,
  PhaseEnergySegment,
  PhaseProvenance,
  QualityGatePreset,
  QualityGateThresholds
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

export const GATE_THRESHOLD_CEILINGS = {
  minPercent: 1,
  maxCvPercent: 50,
  maxDriftPercent: 40
} as const;

export function resolvePresetGateThresholds(
  envMode: ExecutionEnvironmentMode,
  customOverride?: { validMaxCvPercent?: number; validMaxDriftPercent?: number } | null
): QualityGateThresholds {
  const defaultCv = envMode === 'real_world' ? 25 : 10;
  const defaultDrift = envMode === 'real_world' ? 20 : 15;

  const clampPercent = (raw: number | undefined, fallback: number, maxCap: number): number => {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
    const bounded = Math.min(maxCap, Math.max(GATE_THRESHOLD_CEILINGS.minPercent, raw));
    return Number(bounded.toFixed(2));
  };

  const validMaxCvPercent = clampPercent(
    customOverride?.validMaxCvPercent,
    defaultCv,
    GATE_THRESHOLD_CEILINGS.maxCvPercent
  );
  const validMaxDriftPercent = clampPercent(
    customOverride?.validMaxDriftPercent,
    defaultDrift,
    GATE_THRESHOLD_CEILINGS.maxDriftPercent
  );

  let preset: QualityGatePreset = 'custom';
  if (validMaxCvPercent === 10 && validMaxDriftPercent === 15) {
    preset = 'quiet_lab_strict';
  } else if (validMaxCvPercent === 25 && validMaxDriftPercent === 20) {
    preset = 'real_world_desktop';
  }

  return {
    preset,
    validMaxCvPercent,
    validMaxDriftPercent
  };
}

/**
 * Fail-closed normalization of raw energy quality status (MAEF v1.0.1 T01):
 * - null / undefined / empty string -> 'UNAVAILABLE'
 * - known canonical statuses -> exact canonical value ('ESTIMATED'/'FALLBACK' -> 'QUALIFIED')
 * - unknown non-empty values -> 'INCONCLUSIVE' (never silently promoted to 'QUALIFIED')
 */
export function normalizeRawQualityStatus(value: unknown): RawQualityStatus {
  if (value === null || value === undefined) return 'UNAVAILABLE';
  if (typeof value !== 'string') return 'INCONCLUSIVE';
  const upper = value.trim().toUpperCase();
  if (!upper) return 'UNAVAILABLE';
  if (
    upper === 'VALID' ||
    upper === 'QUALIFIED' ||
    upper === 'INCONCLUSIVE' ||
    upper === 'INVALID' ||
    upper === 'UNAVAILABLE'
  ) {
    return upper;
  }
  if (upper === 'ESTIMATED' || upper === 'FALLBACK') return 'QUALIFIED';
  if (upper === 'UNCERTAIN') return 'INCONCLUSIVE';
  return 'INCONCLUSIVE';
}

const HARDWARE_SENSOR_TOKENS = ['emi', 'rapl', 'nvml', 'pawnio', 'counter'];
const REAL_FAULT_NOTE_TOKENS = [
  'phase_duration_below_sensor_reliability_window',
  'snr_below_minimum_threshold',
  'sampling_interval_invalid',
  'baseline_analysis_unavailable',
  'baseline_or_incremental_unavailable',
  'gross_energy_or_duration_unavailable',
  'baseline_unavailable',
  'baseline_not_stable',
  'hardware_energy_sensor_unavailable',
  'negative_incremental',
  'exceeds_hard_limit',
  'interference',
  'anomaly',
  'mismatch',
  'broken',
  'heuristic',
  'modelled'
];
const REDUNDANT_GUM_NOISE_TOKENS = [
  'incremental_uncertainty_unavailable_or_partial',
  'gross_uncertainty_missing_or_unqualified_for_gum',
  'baseline_standard_uncertainty_missing_or_unqualified_for_gum',
  'raw sensor uncertainty lacks explicit k=1 gum certificate',
  'sensor provider reported no gross energy uncertainty',
  'signed value retained; total gum and total conservative bound remain none',
  'autocorrelation_unverified_iid_mad_se_not_gum_qualified',
  'moderate_baseline_cv'
];

export interface RunQualityCompatInput {
  quality_raw_status?: unknown;
  rawStatus?: unknown;
  qualityStatus?: unknown;
  quality_verdict?: unknown;
  qualityBadge?: unknown;
  target_type?: unknown;
  executionTarget?: unknown;
  sourceMode?: unknown;
  energy_method?: unknown;
  energy_kind?: unknown;
  grossEnergy?: { method?: unknown; kind?: unknown; joules?: unknown } | null;
  baseline_protocol?: unknown;
  baseline_stability?: unknown;
  baseline_pre_cv_pct?: unknown;
  baseline_post_cv_pct?: unknown;
  baseline_drift_pct?: unknown;
  net_or_modelled_energy_j?: unknown;
  incrementalJoules?: unknown;
  gross_energy_j?: unknown;
  totalJoules?: unknown;
  energy_notes?: unknown;
  qualityMetrics?: {
    cvPercent?: unknown;
    driftPercent?: unknown;
    reasons?: unknown;
  } | null;
}

/**
 * Strips redundant per-run "no factory GUM k=1 certificate" strings from UI cards;
 * these are summarized once at the top of Report Risultati and Studio Report Tesi.
 */
export function filterUiQualityReasons(reasons: unknown): string[] {
  if (!Array.isArray(reasons)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of reasons) {
    const msg = String(raw ?? '').trim();
    if (!msg) continue;
    const lower = msg.toLowerCase();
    if (REDUNDANT_GUM_NOISE_TOKENS.some((tok) => lower.includes(tok))) continue;
    if (!seen.has(msg)) {
      seen.add(msg);
      out.push(msg);
    }
  }
  return out;
}

/**
 * Resolves effective 5-state RawQualityStatus with backward compatibility for
 * historical campaign/result JSONs recorded before CV<=10%/Drift<=15% internal-sensor parity.
 */
export function resolveEffectiveRunQualityStatus(run: RunQualityCompatInput): RawQualityStatus {
  const rawField = run.quality_raw_status ?? run.rawStatus ?? run.qualityStatus;
  const rawUpper = typeof rawField === 'string' ? rawField.trim().toUpperCase() : '';
  const verdictField = run.quality_verdict ?? run.qualityBadge;
  const verdictLower = typeof verdictField === 'string' ? verdictField.trim().toLowerCase() : '';

  if (rawUpper === 'VALID' || (!rawUpper && verdictLower === 'valid')) return 'VALID';
  if (
    rawUpper === 'UNAVAILABLE' ||
    rawUpper === 'ERROR' ||
    rawUpper === 'SKIPPED' ||
    verdictLower === 'unavailable' ||
    verdictLower === 'sensor_unavailable' ||
    verdictLower === 'error' ||
    verdictLower === 'skipped'
  ) {
    return 'UNAVAILABLE';
  }
  if (rawUpper === 'INVALID') return 'INVALID';

  const fallbackStatus: RawQualityStatus = rawUpper
    ? normalizeRawQualityStatus(rawUpper)
    : verdictLower === 'uncertain'
      ? 'INCONCLUSIVE'
      : normalizeRawQualityStatus(verdictField);

  if (fallbackStatus !== 'INCONCLUSIVE' && fallbackStatus !== 'QUALIFIED') {
    return fallbackStatus;
  }

  const targetType = String(run.target_type ?? run.executionTarget ?? '').trim().toLowerCase();
  const sourceMode = String(run.sourceMode ?? '').trim().toLowerCase();
  const energyMethod = String(run.energy_method ?? run.grossEnergy?.method ?? '').trim().toLowerCase();
  const energyKind = String(run.energy_kind ?? run.grossEnergy?.kind ?? '').trim().toLowerCase();

  if (
    targetType.startsWith('cloud') ||
    sourceMode.includes('cloud') ||
    energyKind === 'modelled' ||
    energyMethod.includes('modelled') ||
    energyMethod.includes('ecologits') ||
    energyMethod.includes('roofline')
  ) {
    return fallbackStatus;
  }

  if (!HARDWARE_SENSOR_TOKENS.some((tok) => energyMethod.includes(tok))) {
    return fallbackStatus;
  }

  const asFinite = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null;

  const preCv = asFinite(run.baseline_pre_cv_pct ?? run.qualityMetrics?.cvPercent);
  const postCv = asFinite(run.baseline_post_cv_pct);
  const drift = asFinite(run.baseline_drift_pct ?? run.qualityMetrics?.driftPercent);

  if ((preCv !== null && preCv > 10) || (postCv !== null && postCv > 10) || (drift !== null && drift > 15)) {
    return 'INVALID';
  }

  const stability = String(run.baseline_stability ?? '').trim().toLowerCase();
  if (stability && stability !== 'stable') {
    return fallbackStatus;
  }

  const notesArr: string[] = [];
  if (typeof run.energy_notes === 'string' && run.energy_notes.trim()) {
    notesArr.push(run.energy_notes);
  }
  if (Array.isArray(run.qualityMetrics?.reasons)) {
    notesArr.push(...run.qualityMetrics.reasons.map(String));
  }
  const combinedNotes = notesArr.join('; ').toLowerCase();
  if (REAL_FAULT_NOTE_TOKENS.some((tok) => combinedNotes.includes(tok))) {
    return fallbackStatus;
  }

  const netJ = asFinite(run.net_or_modelled_energy_j ?? run.incrementalJoules);
  const grossJ = asFinite(run.gross_energy_j ?? run.totalJoules ?? run.grossEnergy?.joules);
  const baselineProto = String(run.baseline_protocol ?? '').trim().toLowerCase();
  const hasNonNegativeEnergy =
    (netJ !== null && netJ >= 0) ||
    (baselineProto === 'no-baseline' && grossJ !== null && grossJ >= 0);

  if (!hasNonNegativeEnergy) {
    return fallbackStatus;
  }

  return 'VALID';
}

export function resolveEffectiveSegmentQualityStatus(
  seg: Record<string, any> | null | undefined,
  energyMethod?: unknown
): RawQualityStatus {
  if (!seg || typeof seg !== 'object') return 'UNAVAILABLE';
  const q = (seg.quality && typeof seg.quality === 'object' ? seg.quality : {}) as Record<string, any>;
  const rawUpper = String(q.raw_status ?? q.rawStatus ?? '').trim().toUpperCase();
  const verdictLower = String(q.verdict ?? '').trim().toLowerCase();

  if (rawUpper === 'VALID' || (!rawUpper && verdictLower === 'valid')) return 'VALID';
  if (
    rawUpper === 'UNAVAILABLE' ||
    rawUpper === 'ERROR' ||
    rawUpper === 'SKIPPED' ||
    verdictLower === 'unavailable' ||
    verdictLower === 'sensor_unavailable' ||
    verdictLower === 'error' ||
    verdictLower === 'skipped'
  ) {
    return 'UNAVAILABLE';
  }
  if (rawUpper === 'INVALID') return 'INVALID';

  const fallbackStatus: RawQualityStatus = rawUpper
    ? normalizeRawQualityStatus(rawUpper)
    : verdictLower === 'uncertain'
      ? 'INCONCLUSIVE'
      : normalizeRawQualityStatus(q.verdict);

  if (fallbackStatus !== 'INCONCLUSIVE' && fallbackStatus !== 'QUALIFIED') {
    return fallbackStatus;
  }

  const provenance = String(seg.provenance ?? '').trim().toLowerCase();
  if (provenance !== 'measured_counter_checkpoint') {
    return fallbackStatus;
  }

  const methodLower = String(energyMethod ?? '').trim().toLowerCase();
  if (
    methodLower &&
    (methodLower.includes('modelled') ||
      methodLower.includes('ecologits') ||
      methodLower.includes('roofline') ||
      !HARDWARE_SENSOR_TOKENS.some((tok) => methodLower.includes(tok)))
  ) {
    return fallbackStatus;
  }

  const asFinite = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null;

  const cvPct = asFinite(q.cv_percent ?? q.cvPercent);
  const driftPct = asFinite(q.drift_percent ?? q.driftPercent);
  if ((cvPct !== null && cvPct > 10) || (driftPct !== null && driftPct > 15)) {
    return 'INVALID';
  }

  const durS = asFinite(seg.duration_s ?? seg.durationS);
  const minRelS = asFinite(seg.min_reliable_duration_s ?? seg.minReliableDurationS);
  if (durS !== null && minRelS !== null && durS > 0 && durS < minRelS) {
    return fallbackStatus;
  }

  const reasons = Array.isArray(q.reasons) ? q.reasons.map((r: unknown) => String(r).toLowerCase()) : [];
  const combinedReasons = reasons.join('; ');
  if (REAL_FAULT_NOTE_TOKENS.some((tok) => combinedReasons.includes(tok))) {
    return fallbackStatus;
  }

  const incJ = asFinite(seg.incremental_energy_j ?? seg.incrementalEnergyJ);
  const grossJ = asFinite(seg.gross_energy_j ?? seg.grossEnergyJ);
  const hasNonNegativeEnergy =
    (incJ !== null && incJ >= 0) || (incJ === null && grossJ !== null && grossJ >= 0);

  if (!hasNonNegativeEnergy) {
    return fallbackStatus;
  }

  return 'VALID';
}

export type EnergyProvenanceCategory =
  | 'hardware_measurement'
  | 'analytical_model'
  | 'cloud_estimate'
  | 'simulation'
  | 'unavailable';

export interface EnergyProvenanceDescriptor {
  category: EnergyProvenanceCategory;
  label: string;
  pillClass: string;
  textClass: string;
}

export interface QualityDisplayDescriptor {
  label: string;
  qualityLabel: string;
  provenanceCategory: EnergyProvenanceCategory;
  provenanceLabel: string;
  rawStatus: RawQualityStatus;
  effectiveBadge: QualityBadge3;
  pillClass: string;
  textClass: string;
}

export interface QualitySourceHint {
  isEstimated?: boolean;
  isSimulated?: boolean;
  domain?: string | null;
  method?: string | null;
  provenance?: string | null;
}

const HARDWARE_METHOD_OR_DOMAIN_RE = /(emi|rapl|nvml|ipmi|wattsup|external_meter|hardware_counter|measured_counter_checkpoint|host_emi|host_rapl|gpu_nvml|cpu_package|gpu_device)/i;
const SIMULATION_SOURCE_RE = /(simulat|mock|synthetic|dry_run|local_ollama_physics)/i;
const CLOUD_SOURCE_RE = /(cloud|ecologits)/i;
const ANALYTICAL_SOURCE_RE = /(physics|roofline|analytical|heuristic|fallback|estimat|modelled|model_profile)/i;

export function resolveEnergyProvenanceDescriptor(
  hint?: QualitySourceHint,
  lang: 'it' | 'en' = 'it',
  rawStatus?: RawQualityStatus
): EnergyProvenanceDescriptor {
  const isIt = lang === 'it';
  const domain = String(hint?.domain || '').trim();
  const method = String(hint?.method || '').trim();
  const prov = String(hint?.provenance || '').trim();
  const combined = `${domain} ${method} ${prov}`.trim();

  if (
    rawStatus === 'UNAVAILABLE' ||
    domain === 'unavailable' ||
    method === 'unavailable' ||
    prov === 'not_applicable' ||
    (!combined && !hint?.isSimulated && !hint?.isEstimated)
  ) {
    return {
      category: 'unavailable',
      label: isIt ? 'Non disponibile' : 'Unavailable',
      pillClass: 'bg-slate-800/80 text-slate-300 border-slate-700',
      textClass: 'text-slate-400'
    };
  }

  if (hint?.isSimulated || SIMULATION_SOURCE_RE.test(combined)) {
    return {
      category: 'simulation',
      label: isIt ? 'Simulazione' : 'Simulation',
      pillClass: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/40',
      textClass: 'text-indigo-300'
    };
  }

  if (CLOUD_SOURCE_RE.test(combined)) {
    return {
      category: 'cloud_estimate',
      label: isIt ? 'Stima cloud' : 'Cloud estimate',
      pillClass: 'bg-purple-500/15 text-purple-300 border-purple-500/40',
      textClass: 'text-purple-300'
    };
  }

  if (hint?.isEstimated || ANALYTICAL_SOURCE_RE.test(combined)) {
    return {
      category: 'analytical_model',
      label: isIt ? 'Modello analitico' : 'Analytical model',
      pillClass: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
      textClass: 'text-amber-300'
    };
  }

  if (HARDWARE_METHOD_OR_DOMAIN_RE.test(combined)) {
    return {
      category: 'hardware_measurement',
      label: isIt ? 'Misura hardware' : 'Hardware measurement',
      pillClass: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40',
      textClass: 'text-cyan-300'
    };
  }

  return {
    category: 'unavailable',
    label: isIt ? 'Non disponibile' : 'Unavailable',
    pillClass: 'bg-slate-800/80 text-slate-300 border-slate-700',
    textClass: 'text-slate-400'
  };
}

export function getQualityDisplayDescriptor(
  rawStatus: RawQualityStatus,
  lang: 'it' | 'en' = 'it',
  sourceHint?: QualitySourceHint
): QualityDisplayDescriptor {
  const isIt = lang === 'it';
  const effectiveBadge = mapRawStatusToUiBadge(rawStatus);
  const prov = resolveEnergyProvenanceDescriptor(sourceHint, lang, rawStatus);
  switch (rawStatus) {
    case 'VALID': {
      const qualityLabel = isIt ? 'Valida' : 'Valid';
      return {
        label: `● ${qualityLabel}`,
        qualityLabel,
        provenanceCategory: prov.category,
        provenanceLabel: prov.label,
        rawStatus,
        effectiveBadge,
        pillClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
        textClass: 'text-emerald-400'
      };
    }
    case 'INVALID': {
      const qualityLabel = isIt ? 'Non valida' : 'Invalid';
      return {
        label: `✖ ${qualityLabel}`,
        qualityLabel,
        provenanceCategory: prov.category,
        provenanceLabel: prov.label,
        rawStatus,
        effectiveBadge,
        pillClass: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
        textClass: 'text-rose-400'
      };
    }
    case 'UNAVAILABLE': {
      const qualityLabel = isIt ? 'Non disponibile' : 'Unavailable';
      return {
        label: `✖ ${qualityLabel}`,
        qualityLabel,
        provenanceCategory: 'unavailable',
        provenanceLabel: prov.label,
        rawStatus,
        effectiveBadge,
        pillClass: 'bg-rose-500/15 text-rose-300 border-rose-500/40',
        textClass: 'text-rose-400'
      };
    }
    case 'QUALIFIED': {
      const qualityLabel = isIt ? 'Qualificata' : 'Qualified';
      return {
        label: `▲ ${qualityLabel}`,
        qualityLabel,
        provenanceCategory: prov.category,
        provenanceLabel: prov.label,
        rawStatus,
        effectiveBadge,
        pillClass: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
        textClass: 'text-amber-400'
      };
    }
    case 'INCONCLUSIVE':
    default: {
      const qualityLabel = isIt ? 'Inconclusiva' : 'Inconclusive';
      return {
        label: `▲ ${qualityLabel}`,
        qualityLabel,
        provenanceCategory: prov.category,
        provenanceLabel: prov.label,
        rawStatus,
        effectiveBadge,
        pillClass: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
        textClass: 'text-amber-400'
      };
    }
  }
}

/**
 * Evaluates a model output against a declarative TestTaskItem rule.
 */
export const ALGORITHM_VERSION = 'casualwatt-core/4.1.0';
export const BASELINE_PROTOCOL_VERSION = 'baseline-v2';
export const VALIDATOR_VERSION = 'deterministic-validator/4.1.0';

export type StructuralComplianceStatus = 'pass' | 'fail' | 'not_evaluated';
export type CorrectnessVerdict = MaefCorrectnessVerdict;

export interface DetailedEvaluationResult {
  taskClass?: MaefTaskClass;
  activeEvaluationLayer?: MaefEvaluationLayer;
  complianceStatus: StructuralComplianceStatus;
  complianceReason: string;
  complianceDetails?: MaefComplianceDetails;
  correctnessVerdict: CorrectnessVerdict;
  correctnessReason: string;
  isCorrect: boolean | null;
  partialScore?: number | null;
  originEvaluations?: MaefOriginEvaluations;
  lexicalOverlapScore?: number | null;
  lexicalOverlapMethod?: 'token_set_overlap';
  posteriorMae?: number | null;
  posteriorRmse?: number | null;
  evidenceConsistency?: number | null;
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
  const startIdx = isArrFirst ? arrIdx : objIdx;
  const openCh = isArrFirst ? '[' : '{';
  const closeCh = isArrFirst ? ']' : '}';

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = startIdx; i < candidate.length; i++) {
    const ch = candidate[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === openCh) {
      depth++;
    } else if (ch === closeCh) {
      depth--;
      if (depth === 0) {
        return candidate.slice(startIdx, i + 1);
      }
    }
  }

  const endIdx = candidate.lastIndexOf(closeCh);
  return endIdx > startIdx ? candidate.slice(startIdx, endIdx + 1) : candidate;
}

function taskHasGroundTruth(task: TestTaskItem, expectedGroundTruth?: string): boolean {
  if (task.taskClass === 'instruction_constraints_only' || task.taskClass === 'reference_free_generation') {
    return false;
  }
  if (task.validationMode === 'numeric') {
    const exp = task.numericSpec?.expected ?? Number(task.expectedGroundTruth ?? expectedGroundTruth);
    return Number.isFinite(exp);
  }
  if (task.validationMode === 'json_exact') {
    return (task.jsonExactSpec?.expected !== undefined ? task.jsonExactSpec.expected : task.expectedOutput) !== undefined;
  }
  if (task.validationMode === 'exact_normalized') {
    return Boolean((task.exactNormalizedSpec?.expected ?? task.expectedGroundTruth ?? expectedGroundTruth ?? '').trim());
  }
  if (task.validationMode === 'exact') {
    return Boolean((task.expectedExact ?? task.expectedGroundTruth ?? expectedGroundTruth ?? '').trim());
  }
  if (task.validationMode === 'bayesian_distribution') {
    return Boolean(task.bayesianSpec);
  }
  if (task.validationMode === 'code_execution') {
    return Boolean(task.codeExecutionSpec);
  }
  if (task.validationMode === 'json_keys' && task.expectedOutput && typeof task.expectedOutput === 'object') {
    return true;
  }
  return Boolean((task.expectedGroundTruth || task.expectedExact || expectedGroundTruth || '').trim());
}

/**
 * L1 Task Classification (MAEF v1.0.1 Section 1.2).
 * Explicitly separates structural instruction constraints from factual correctness oracles.
 */
export function classifyTaskClass(task: TestTaskItem, expectedGroundTruth?: string): MaefTaskClass {
  if (task.taskClass) return task.taskClass;
  if (task.validationMode === 'numeric') return 'numeric_exact_or_tol';
  if (task.validationMode === 'json_exact') return 'structured_json_value';
  if (task.validationMode === 'bayesian_distribution') return 'bayesian_distribution';
  if (task.validationMode === 'code_execution') return 'code_execution';
  if (
    task.validationMode === 'exact' ||
    task.validationMode === 'exact_normalized' ||
    task.validationMode === 'exact_match'
  ) {
    return 'exact_canonical';
  }
  if (task.validationMode === 'json_keys' && task.expectedOutput && typeof task.expectedOutput === 'object') {
    return 'structured_json_value';
  }
  const hasTruth = taskHasGroundTruth(task, expectedGroundTruth);
  if (task.instructionConstraints && task.instructionConstraints.length > 0) {
    return hasTruth ? 'hybrid_constrained_open_ended' : 'instruction_constraints_only';
  }
  if (task.domainGroup === 'instruction' && !hasTruth) {
    return 'instruction_constraints_only';
  }
  if (task.validationMode === 'non_empty') {
    return hasTruth ? 'factual_open_ended' : 'reference_free_generation';
  }
  if (!hasTruth) {
    return 'reference_free_generation';
  }
  return 'exact_canonical';
}

function evaluateSingleInstructionConstraint(trimmed: string, spec: MaefConstraintSpec): MaefConstraintResult {
  switch (spec.constraintType) {
    case 'min_length': {
      const minLen = spec.minLength ?? 1;
      return {
        constraintId: spec.constraintId,
        constraintType: spec.constraintType,
        passed: trimmed.length >= minLen,
        observedValue: trimmed.length,
        expectedSpec: spec.expectedSpec || `length >= ${minLen}`
      };
    }
    case 'max_length': {
      const maxLen = spec.maxLength ?? Number.POSITIVE_INFINITY;
      return {
        constraintId: spec.constraintId,
        constraintType: spec.constraintType,
        passed: trimmed.length <= maxLen,
        observedValue: trimmed.length,
        expectedSpec: spec.expectedSpec || `length <= ${maxLen}`
      };
    }
    case 'required_sections': {
      const required = spec.requiredSections || [];
      const lower = trimmed.toLowerCase();
      const missing = required.filter(sec => !lower.includes(sec.toLowerCase()));
      return {
        constraintId: spec.constraintId,
        constraintType: spec.constraintType,
        passed: missing.length === 0,
        observedValue: missing.length === 0 ? required.length : `missing: ${missing.join(', ')}`,
        expectedSpec: spec.expectedSpec || `sections [${required.join(', ')}]`
      };
    }
    case 'format_regex': {
      const pat = (spec.regexPattern || '').trim();
      const flags = spec.regexFlags !== undefined ? spec.regexFlags : 'i';
      if (!pat || pat.length > 256 || /\([^)]*[+*][^)]*\)[+*?{]/.test(pat)) {
        return {
          constraintId: spec.constraintId,
          constraintType: spec.constraintType,
          passed: false,
          observedValue: 'invalid_or_unsafe_regex',
          expectedSpec: spec.expectedSpec || pat
        };
      }
      try {
        const matched = new RegExp(pat, flags).test(trimmed);
        return {
          constraintId: spec.constraintId,
          constraintType: spec.constraintType,
          passed: matched,
          observedValue: matched ? 'matched' : 'not_matched',
          expectedSpec: spec.expectedSpec || `/${pat}/${flags}`
        };
      } catch {
        return {
          constraintId: spec.constraintId,
          constraintType: spec.constraintType,
          passed: false,
          observedValue: 'regex_error',
          expectedSpec: spec.expectedSpec || pat
        };
      }
    }
    case 'json_schema': {
      const keys = spec.requiredJsonKeys || [];
      try {
        const parsed = JSON.parse(extractJsonSlice(trimmed));
        const isObj = Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed));
        if (!isObj) {
          return {
            constraintId: spec.constraintId,
            constraintType: spec.constraintType,
            passed: false,
            observedValue: 'non_object_json',
            expectedSpec: spec.expectedSpec || `JSON keys [${keys.join(', ')}]`
          };
        }
        const missing = keys.filter(k => !(k in (parsed as Record<string, unknown>)));
        return {
          constraintId: spec.constraintId,
          constraintType: spec.constraintType,
          passed: missing.length === 0,
          observedValue: missing.length === 0 ? keys.length : `missing: ${missing.join(', ')}`,
          expectedSpec: spec.expectedSpec || `JSON keys [${keys.join(', ')}]`
        };
      } catch {
        return {
          constraintId: spec.constraintId,
          constraintType: spec.constraintType,
          passed: false,
          observedValue: 'invalid_json',
          expectedSpec: spec.expectedSpec || `JSON keys [${keys.join(', ')}]`
        };
      }
    }
    case 'item_count': {
      const expectedCount = spec.expectedItemCount ?? 0;
      const lines = trimmed
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(Boolean);
      const listLines = lines.filter(l => /^(?:[-*•]|\d+[.)])\s+/.test(l));
      const observedCount = listLines.length > 0 ? listLines.length : lines.length;
      return {
        constraintId: spec.constraintId,
        constraintType: spec.constraintType,
        passed: observedCount === expectedCount,
        observedValue: observedCount,
        expectedSpec: spec.expectedSpec || `items == ${expectedCount}`
      };
    }
    case 'forbidden_terms': {
      const forbidden = spec.forbiddenTerms || [];
      const found = forbidden.filter(term => {
        const esc = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`(?:\\b|^)${esc}(?:\\b|$)`, 'i').test(trimmed);
      });
      return {
        constraintId: spec.constraintId,
        constraintType: spec.constraintType,
        passed: found.length === 0,
        observedValue: found.length === 0 ? 'none' : `found: ${found.join(', ')}`,
        expectedSpec: spec.expectedSpec || `forbid [${forbidden.join(', ')}]`
      };
    }
    default: {
      if (spec.regexPattern) {
        return evaluateSingleInstructionConstraint(trimmed, {
          ...spec,
          constraintType: 'format_regex'
        });
      }
      return {
        constraintId: spec.constraintId,
        constraintType: spec.constraintType,
        passed: trimmed.length > 0,
        observedValue: trimmed.length > 0 ? 'non_empty' : 'empty',
        expectedSpec: spec.expectedSpec
      };
    }
  }
}

export function evaluateInstructionConstraints(
  text: string,
  constraints: MaefConstraintSpec[] | undefined
): MaefComplianceDetails | undefined {
  if (!constraints || constraints.length === 0) return undefined;
  const trimmed = (text ?? '').trim();
  const constraintResults = constraints.map(c => evaluateSingleInstructionConstraint(trimmed, c));
  const passedConstraints = constraintResults.filter(r => r.passed).length;
  const totalConstraints = constraintResults.length;
  return {
    passedConstraints,
    failedConstraints: totalConstraints - passedConstraints,
    totalConstraints,
    constraintResults
  };
}

function finalizeL2Outcome(
  taskClass: MaefTaskClass,
  base: DetailedEvaluationResult,
  extraComplianceDetails?: MaefComplianceDetails
): DetailedEvaluationResult {
  let complianceStatus = base.complianceStatus;
  let complianceReason = base.complianceReason;
  const complianceDetails = extraComplianceDetails ?? base.complianceDetails;

  if (extraComplianceDetails && extraComplianceDetails.totalConstraints > 0) {
    if (extraComplianceDetails.failedConstraints > 0) {
      complianceStatus = 'fail';
      const failedIds = extraComplianceDetails.constraintResults
        .filter(r => !r.passed)
        .map(r => r.constraintId)
        .join(', ');
      complianceReason = `Failed ${extraComplianceDetails.failedConstraints}/${extraComplianceDetails.totalConstraints} instruction constraints (${failedIds})`;
    } else if (complianceStatus === 'not_evaluated') {
      complianceStatus = 'pass';
      complianceReason = `Passed all ${extraComplianceDetails.totalConstraints} instruction constraints`;
    }
  }

  const verdict = base.correctnessVerdict;
  const activeEvaluationLayer: MaefEvaluationLayer =
    base.activeEvaluationLayer ??
    (verdict === 'correct' || verdict === 'incorrect' || verdict === 'partially_correct'
      ? 'L2_deterministic'
      : 'none');
  const partialScore =
    base.partialScore !== undefined
      ? base.partialScore
      : verdict === 'correct'
        ? 1.0
        : verdict === 'incorrect'
          ? 0.0
          : null;

  return {
    ...base,
    taskClass,
    activeEvaluationLayer,
    complianceStatus,
    complianceReason,
    complianceDetails,
    partialScore,
    originEvaluations: base.originEvaluations ?? {
      l2: {
        scorerId: 'deterministic-validator',
        scorerVersion: VALIDATOR_VERSION,
        verdict,
        partialScore,
        rationale: base.correctnessReason
      }
    }
  };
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
  const taskClass = classifyTaskClass(task, expectedGroundTruth);
  const instructionDetails = evaluateInstructionConstraints(rawText, task.instructionConstraints);

  if (!trimmed) {
    if (taskClass === 'instruction_constraints_only') {
      return finalizeL2Outcome(
        taskClass,
        {
          complianceStatus: 'fail',
          complianceReason: 'Empty response fails instruction constraints',
          correctnessVerdict: 'not_applicable',
          correctnessReason: 'Instruction-constraint task evaluates structural compliance only (not factual correctness)',
          isCorrect: null,
          partialScore: null,
          activeEvaluationLayer: 'none',
          lexicalOverlapScore: null
        },
        instructionDetails
      );
    }
    const hasTruth = taskHasGroundTruth(task, expectedGroundTruth);
    return finalizeL2Outcome(
      taskClass,
      {
        complianceStatus: 'fail',
        complianceReason: 'Empty response output',
        correctnessVerdict: hasTruth ? 'incorrect' : 'unverified',
        correctnessReason: hasTruth
          ? 'Empty response fails ground-truth verification'
          : 'Empty response cannot be verified (no ground truth)',
        isCorrect: hasTruth ? false : null,
        partialScore: hasTruth ? 0.0 : null,
        activeEvaluationLayer: hasTruth ? 'L2_deterministic' : 'none',
        lexicalOverlapScore: hasTruth ? 0 : null,
        lexicalOverlapMethod: hasTruth ? 'token_set_overlap' : undefined
      },
      instructionDetails
    );
  }

  // Deterministic Mode: numeric
  if (task.validationMode === 'numeric') {
    const spec = task.numericSpec;
    const expected = spec?.expected ?? Number(task.expectedGroundTruth ?? expectedGroundTruth);
    if (!Number.isFinite(expected)) {
      return finalizeL2Outcome(taskClass, {
        complianceStatus: 'not_evaluated',
        complianceReason: 'No finite numeric target specified',
        correctnessVerdict: 'unverified',
        correctnessReason: 'Missing finite numeric reference',
        isCorrect: null,
        lexicalOverlapScore: null,
        lexicalOverlapMethod: 'token_set_overlap'
      }, instructionDetails);
    }
    const actual = extractSingleScalarNumber(trimmed);
    if (actual === null) {
      return finalizeL2Outcome(taskClass, {
        complianceStatus: 'fail',
        complianceReason: `Expected a finite numeric scalar (target ${expected}), got "${trimmed.slice(0, 48)}"`,
        correctnessVerdict: 'incorrect',
        correctnessReason: `Output is not a valid finite numeric scalar for expected ${expected}`,
        isCorrect: false,
        lexicalOverlapScore: 0,
        lexicalOverlapMethod: 'token_set_overlap'
      }, instructionDetails);
    }
    if (spec?.requireInteger && !Number.isInteger(actual)) {
      return finalizeL2Outcome(taskClass, {
        complianceStatus: 'fail',
        complianceReason: `Expected integer scalar, got ${actual}`,
        correctnessVerdict: 'incorrect',
        correctnessReason: `Integer constraint failed: ${actual} is not an integer`,
        isCorrect: false,
        lexicalOverlapScore: 0,
        lexicalOverlapMethod: 'token_set_overlap'
      }, instructionDetails);
    }
    const absTol = spec?.absoluteTolerance ?? 1e-6;
    const relTol = spec?.relativeTolerance ?? 0;
    const comparedActual =
      typeof spec?.precisionDecimals === 'number' && spec.precisionDecimals >= 0
        ? Number(actual.toFixed(spec.precisionDecimals))
        : actual;
    const comparedExpected =
      typeof spec?.precisionDecimals === 'number' && spec.precisionDecimals >= 0
        ? Number(expected.toFixed(spec.precisionDecimals))
        : expected;
    const absErr = Math.abs(comparedActual - comparedExpected);
    const unifiedTolerance = Math.max(absTol, relTol * Math.abs(comparedExpected));
    const ok = absErr <= unifiedTolerance;
    return finalizeL2Outcome(taskClass, {
      complianceStatus: 'pass',
      complianceReason: `Parsed finite numeric scalar: ${actual}`,
      correctnessVerdict: ok ? 'correct' : 'incorrect',
      correctnessReason: ok
        ? `Numeric match ${actual} ≈ ${expected} (|err|=${absErr.toExponential(2)} <= tol=${unifiedTolerance.toExponential(2)})`
        : `Numeric mismatch: expected ${expected} (±${unifiedTolerance}), got ${actual}`,
      isCorrect: ok,
      lexicalOverlapScore: ok ? 1 : 0,
      lexicalOverlapMethod: 'token_set_overlap'
    }, instructionDetails);
  }

  // Deterministic Mode: json_exact
  if (task.validationMode === 'json_exact') {
    const expected = task.jsonExactSpec?.expected !== undefined ? task.jsonExactSpec.expected : task.expectedOutput;
    const jsonSlice = extractJsonSlice(trimmed);
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonSlice);
    } catch {
      return finalizeL2Outcome(taskClass, {
        complianceStatus: 'fail',
        complianceReason: 'Output is not valid JSON',
        correctnessVerdict: expected !== undefined ? 'incorrect' : 'unverified',
        correctnessReason: expected !== undefined ? 'Invalid JSON fails json_exact contract' : 'Invalid JSON',
        isCorrect: expected !== undefined ? false : null,
        lexicalOverlapScore: 0,
        lexicalOverlapMethod: 'token_set_overlap'
      }, instructionDetails);
    }
    if (expected === undefined) {
      return finalizeL2Outcome(taskClass, {
        complianceStatus: 'pass',
        complianceReason: 'Valid JSON parsed (no expected object provided)',
        correctnessVerdict: 'unverified',
        correctnessReason: 'No ground truth JSON target specified',
        isCorrect: null,
        lexicalOverlapScore: null,
        lexicalOverlapMethod: 'token_set_overlap'
      }, instructionDetails);
    }
    const cmp = deepJsonCompare(parsed, expected, {
      ignoreObjectKeyOrder: task.jsonExactSpec?.ignoreObjectKeyOrder !== false,
      numericAbsTol: task.jsonExactSpec?.numericAbsoluteTolerance ?? 1e-6
    });
    return finalizeL2Outcome(taskClass, {
      complianceStatus: cmp.equal ? 'pass' : 'fail',
      complianceReason: cmp.equal ? 'Valid JSON matching exact schema and types' : (cmp.reason || 'JSON value/type mismatch'),
      correctnessVerdict: cmp.equal ? 'correct' : 'incorrect',
      correctnessReason: cmp.equal ? 'Exact JSON types and values verified' : (cmp.reason || 'JSON output differs from ground truth'),
      isCorrect: cmp.equal,
      lexicalOverlapScore: cmp.equal ? 1 : 0,
      lexicalOverlapMethod: 'token_set_overlap'
    }, instructionDetails);
  }

  // Deterministic Mode: exact_normalized
  if (task.validationMode === 'exact_normalized') {
    const steps = task.exactNormalizedSpec?.normalization || ['trim', 'collapse_whitespace'];
    const expectedRaw = task.exactNormalizedSpec?.expected ?? task.expectedGroundTruth ?? expectedGroundTruth ?? '';
    if (!expectedRaw) {
      return finalizeL2Outcome(taskClass, {
        complianceStatus: 'not_evaluated',
        complianceReason: 'No exact_normalized target specified',
        correctnessVerdict: 'unverified',
        correctnessReason: 'No ground truth string specified',
        isCorrect: null,
        lexicalOverlapScore: null,
        lexicalOverlapMethod: 'token_set_overlap'
      }, instructionDetails);
    }
    const normActual = applyPredeclaredNormalization(rawText, steps);
    const normExpected = applyPredeclaredNormalization(expectedRaw, steps);
    const ok = normActual === normExpected;
    return finalizeL2Outcome(taskClass, {
      complianceStatus: ok ? 'pass' : 'fail',
      complianceReason: ok
        ? `Matched after predeclared normalization [${steps.join(', ')}]`
        : `Normalized mismatch: expected "${normExpected}", got "${normActual.slice(0, 60)}"`,
      correctnessVerdict: ok ? 'correct' : 'incorrect',
      correctnessReason: ok
        ? `Exact normalized match "${normExpected}"`
        : `Normalized string "${normActual.slice(0, 60)}" != "${normExpected}"`,
      isCorrect: ok,
      lexicalOverlapScore: ok ? 1 : 0,
      lexicalOverlapMethod: 'token_set_overlap'
    }, instructionDetails);
  }

  // Deterministic Mode: exact (no implicit normalization)
  if (task.validationMode === 'exact') {
    const expectedRaw = task.expectedExact ?? task.expectedGroundTruth ?? expectedGroundTruth ?? '';
    if (!expectedRaw) {
      return finalizeL2Outcome(taskClass, {
        complianceStatus: 'not_evaluated',
        complianceReason: 'No exact target specified',
        correctnessVerdict: 'unverified',
        correctnessReason: 'No exact ground truth specified',
        isCorrect: null,
        lexicalOverlapScore: null,
        lexicalOverlapMethod: 'token_set_overlap'
      }, instructionDetails);
    }
    const ok = rawText === expectedRaw;
    return finalizeL2Outcome(taskClass, {
      complianceStatus: ok ? 'pass' : 'fail',
      complianceReason: ok ? `Strict exact match "${expectedRaw}"` : `Expected strict exact "${expectedRaw}", got "${rawText.slice(0, 60)}"`,
      correctnessVerdict: ok ? 'correct' : 'incorrect',
      correctnessReason: ok ? `Exact match "${expectedRaw}"` : `Strict equality check failed against "${expectedRaw}"`,
      isCorrect: ok,
      lexicalOverlapScore: ok ? 1 : 0,
      lexicalOverlapMethod: 'token_set_overlap'
    }, instructionDetails);
  }

  // Deterministic Mode: bayesian_distribution
  if (task.validationMode === 'bayesian_distribution' && task.bayesianSpec) {
    const spec = task.bayesianSpec;
    const jsonSlice = extractJsonSlice(trimmed);
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonSlice);
    } catch {
      return finalizeL2Outcome(taskClass, {
        complianceStatus: 'fail',
        complianceReason: 'Bayesian output is not valid JSON',
        correctnessVerdict: 'incorrect',
        correctnessReason: 'Output must be a valid JSON probability distribution object',
        isCorrect: false,
        distributionValid: false,
        evidenceConsistency: 0,
        topStateMatch: false,
        posteriorMae: null,
        posteriorRmse: null,
        lexicalOverlapScore: null
      }, instructionDetails);
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return finalizeL2Outcome(taskClass, {
        complianceStatus: 'fail',
        complianceReason: 'Bayesian output must be a JSON object mapping states to probabilities',
        correctnessVerdict: 'incorrect',
        correctnessReason: 'Parsed JSON is not a state-probability map',
        isCorrect: false,
        distributionValid: false,
        evidenceConsistency: 0,
        topStateMatch: false,
        posteriorMae: null,
        posteriorRmse: null,
        lexicalOverlapScore: null
      }, instructionDetails);
    }

    const predObj = parsed as Record<string, unknown>;
    const missingStates = spec.states.filter(st => typeof predObj[st] !== 'number' || !Number.isFinite(predObj[st] as number));
    const extraStates = Object.keys(predObj).filter(k => !spec.states.includes(k));
    if (missingStates.length > 0 || extraStates.length > 0) {
      const detail =
        missingStates.length > 0
          ? `Missing or non-numeric states: ${missingStates.join(', ')}`
          : `Unexpected undeclared states: ${extraStates.join(', ')}`;
      return finalizeL2Outcome(taskClass, {
        complianceStatus: 'fail',
        complianceReason: detail,
        correctnessVerdict: 'incorrect',
        correctnessReason: detail,
        isCorrect: false,
        distributionValid: false,
        evidenceConsistency: 0,
        topStateMatch: false,
        posteriorMae: null,
        posteriorRmse: null,
        lexicalOverlapScore: null
      }, instructionDetails);
    }

    const probs = spec.states.map(st => Number(predObj[st]));
    const nonNegative = probs.every(p => p >= 0 && p <= 1);
    const sum = probs.reduce((a, b) => a + b, 0);
    const tol = spec.tolerance ?? 0.0001;
    const simplexTol = Math.max(tol * spec.states.length, 1e-3);
    const distributionValid = nonNegative && Math.abs(sum - 1.0) <= simplexTol;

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
    const zeroImpossibleRespected = spec.states
      .filter(st => (spec.expectedProbabilities[st] ?? 0) === 0)
      .every(st => Number(predObj[st]) <= Math.max(tol, 1e-4));
    const ok = distributionValid && maxErr <= tol && zeroImpossibleRespected;
    const evidenceConsistency = !distributionValid
      ? 0
      : !zeroImpossibleRespected
        ? 0.25
        : ok
          ? 1
          : topStateMatch
            ? 0.75
            : 0.5;

    return finalizeL2Outcome(taskClass, {
      complianceStatus: distributionValid ? 'pass' : 'fail',
      complianceReason: distributionValid
        ? `Valid probability distribution over ${spec.variable} (sum=${sum.toFixed(4)})`
        : `Invalid probability sum (${sum.toFixed(4)} != 1.0 ±${simplexTol}) or out-of-range values`,
      correctnessVerdict: ok ? 'correct' : 'incorrect',
      correctnessReason: ok
        ? `Posterior matches within ±${tol} (MAE=${posteriorMae}, RMSE=${posteriorRmse}, Top=${predTopState}, ev=${evidenceConsistency})`
        : `Posterior error max=${maxErr.toFixed(4)} > tol=${tol} (MAE=${posteriorMae}, RMSE=${posteriorRmse}, ev=${evidenceConsistency})`,
      isCorrect: ok,
      posteriorMae,
      posteriorRmse,
      evidenceConsistency,
      topStateMatch,
      distributionValid,
      lexicalOverlapScore: null
    }, instructionDetails);
  }

  // Deterministic Mode: code_execution (sync fallback checks syntax/signature only and marks indeterminate)
  if (task.validationMode === 'code_execution') {
    const entry = task.codeExecutionSpec?.entryPoint || '';
    const hasDef = entry ? new RegExp(`def\\s+${entry}\\s*\\(`).test(trimmed) : /def\s+[A-Za-z_]\w*\s*\(/.test(trimmed);
    return finalizeL2Outcome(taskClass, {
      complianceStatus: hasDef ? 'pass' : 'fail',
      complianceReason: hasDef
        ? `Python signature def ${entry || '...'} present (requires sandbox execution)`
        : `Missing required function definition def ${entry}(...)`,
      correctnessVerdict: hasDef ? 'indeterminate' : 'incorrect',
      correctnessReason: hasDef
        ? 'Unit tests not yet executed in Python sandbox; use evaluateTaskOutcomeAsync'
        : `Function ${entry} not found in output`,
      isCorrect: hasDef ? null : false,
      lexicalOverlapScore: null
    }, instructionDetails);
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
        if (pat.length > 256 || /\([^)]*[+*][^)]*\)[+*?{]/.test(pat)) {
          complianceStatus = 'fail';
          complianceReason = 'Rejected potentially unsafe nested-quantifier regex (ReDoS guard)';
        } else {
          try {
            const rx = new RegExp(pat, flags);
            const ok = rx.test(trimmed);
            complianceStatus = ok ? 'pass' : 'fail';
            complianceReason = ok ? `Matched /${pat}/${flags}` : `Did not match /${pat}/${flags}`;
          } catch {
            complianceStatus = 'fail';
            complianceReason = `Invalid regex pattern: ${pat}`;
          }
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

  // 2. Factual Correctness Check (strictly separated from structural/instruction compliance)
  let correctnessVerdict: CorrectnessVerdict = 'unverified';
  let correctnessReason = 'No ground truth reference provided to verify factual correctness';
  let isCorrect: boolean | null = null;
  let activeEvaluationLayer: MaefEvaluationLayer = 'none';

  const isInstructionOnlyTask = taskClass === 'instruction_constraints_only';
  const isOpenEndedTask =
    taskClass === 'factual_open_ended' ||
    taskClass === 'reasoning_open_ended' ||
    taskClass === 'hybrid_constrained_open_ended';

  if (isInstructionOnlyTask) {
    // MAEF v1.0.1 Section 1.3: instruction compliance NEVER asserts factual correctness
    correctnessVerdict = 'not_applicable';
    correctnessReason = 'Instruction-constraint task evaluates structural compliance only (not factual correctness)';
    isCorrect = null;
    activeEvaluationLayer = 'none';
  } else if (isOpenEndedTask) {
    // MAEF v1.0.1 T02: L2 NEVER uses lexical wordMatch to assert factual correctness on open-ended tasks
    correctnessVerdict = 'unverified';
    correctnessReason = 'open_ended_task_requires_l3_or_l4';
    isCorrect = null;
    activeEvaluationLayer = 'none';
  } else if (
    // Support json_keys paired with structured expectedOutput object
    task.validationMode === 'json_keys' &&
    task.expectedOutput &&
    typeof task.expectedOutput === 'object'
  ) {
    if (complianceStatus === 'fail' || !parsedJsonCandidate) {
      correctnessVerdict = 'incorrect';
      correctnessReason = complianceReason;
      isCorrect = false;
      activeEvaluationLayer = 'L2_deterministic';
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
        activeEvaluationLayer = 'L2_deterministic';
      } else {
        correctnessVerdict = 'incorrect';
        correctnessReason = mismatches[0];
        isCorrect = false;
        activeEvaluationLayer = 'L2_deterministic';
      }
    }
  } else {
    const targetTruth = (task.expectedGroundTruth || task.expectedExact || expectedGroundTruth || '').trim();
    if (targetTruth) {
      const normText = trimmed.toLowerCase();
      const normTruth = targetTruth.toLowerCase();
      const isExact = normText === normTruth;

      const escaped = targetTruth.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const negationTokensRx = /\b(?:not|non|mai|never|neither|nor)\b|\b\w+n't\b/i;
      const truthContainsNegation = negationTokensRx.test(normTruth);
      const directNegationOfTruth =
        !truthContainsNegation &&
        new RegExp(
          `(?:\\b(?:not|non|never|mai|neither|nor|isn't|aren't|wasn't|weren't)\\b\\s+(?:the\\s+|a\\s+|an\\s+|il\\s+|la\\s+|lo\\s+)?)${escaped}(?:\\b|$)`,
          'i'
        ).test(normText);
      const affirmativeTruthBeforeNegation = new RegExp(
        `(?:^|(?:is|è|are|sono|answer\\s*(?:is|:)|risposta\\s*(?:è|:))\\s+(?:the\\s+|il\\s+|la\\s+)?)` +
          `${escaped}(?:\\b|$)\\s*[,;]?\\s*(?:not|non|rather\\s+than|instead\\s+of)\\b`,
        'i'
      ).test(normText);
      const ambiguousNegation =
        !truthContainsNegation &&
        (directNegationOfTruth || (negationTokensRx.test(normText) && !affirmativeTruthBeforeNegation));

      const ruleFailed = complianceStatus === 'fail';

      if (ruleFailed) {
        correctnessVerdict = 'incorrect';
        correctnessReason = `Failed validation constraints for ground truth "${targetTruth}"`;
        isCorrect = false;
        activeEvaluationLayer = 'L2_deterministic';
      } else if (ambiguousNegation) {
        correctnessVerdict = 'incorrect';
        correctnessReason = `Ambiguous negation detected contradictory to ground truth "${targetTruth}"`;
        isCorrect = false;
        activeEvaluationLayer = 'L2_deterministic';
      } else if (isExact) {
        correctnessVerdict = 'correct';
        correctnessReason = `Exact match against ground truth "${targetTruth}"`;
        isCorrect = true;
        activeEvaluationLayer = 'L2_deterministic';
      } else {
        const startsWord = /^\w/.test(targetTruth);
        const endsWord = /\w$/.test(targetTruth);
        const prefix = startsWord ? '(?:\\b|^)' : '(?:^|\\s|[^\\w])';
        const suffix = endsWord ? '(?:\\b|$)' : '(?=$|\\s|[^\\w])';
        const wordMatch = new RegExp(`${prefix}${escaped}${suffix}`, 'i').test(normText);
        if (wordMatch) {
          correctnessVerdict = 'correct';
          correctnessReason = `Matches ground truth reference "${targetTruth}"`;
          isCorrect = true;
          activeEvaluationLayer = 'L2_deterministic';
        } else {
          correctnessVerdict = 'incorrect';
          correctnessReason = `Does not assert ground truth reference "${targetTruth}"`;
          isCorrect = false;
          activeEvaluationLayer = 'L2_deterministic';
        }
      }
    } else {
      correctnessVerdict = 'unverified';
      correctnessReason = complianceStatus === 'pass'
        ? 'Structural compliance passed, but factual correctness is unverified (no ground truth)'
        : 'Structural compliance failed; correctness unverified';
      isCorrect = null;
      activeEvaluationLayer = 'none';
    }
  }

  let lexicalOverlapScore: number | null = null;
  const refText = (task.expectedGroundTruth || task.expectedExact || expectedGroundTruth || task.expectedSubstring || '').trim();
  if (refText) {
    const wordsOut = new Set(trimmed.toLowerCase().split(/\s+/));
    const wordsRef = new Set(refText.toLowerCase().split(/\s+/));
    let intersection = 0;
    wordsRef.forEach(w => { if (wordsOut.has(w)) intersection++; });
    lexicalOverlapScore = Number((intersection / Math.max(1, wordsRef.size)).toFixed(2));
  }

  return finalizeL2Outcome(
    taskClass,
    {
      activeEvaluationLayer,
      complianceStatus,
      complianceReason,
      correctnessVerdict,
      correctnessReason,
      isCorrect,
      lexicalOverlapScore,
      lexicalOverlapMethod: 'token_set_overlap'
    },
    instructionDetails
  );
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

  const taskClass = classifyTaskClass(task, options?.expectedGroundTruth);
  const instructionDetails = evaluateInstructionConstraints(text ?? '', task.instructionConstraints);
  const trimmed = (text || '').trim();
  const spec = task.codeExecutionSpec;
  if (!trimmed) {
    return finalizeL2Outcome(taskClass, {
      complianceStatus: 'fail',
      complianceReason: 'Empty Python response',
      correctnessVerdict: 'incorrect',
      correctnessReason: 'Empty code output cannot pass unit tests',
      isCorrect: false,
      testsPassed: 0,
      testsTotal: spec.tests.length,
      lexicalOverlapScore: null
    }, instructionDetails);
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
    return finalizeL2Outcome(taskClass, {
      complianceStatus: hasEntryDef ? 'pass' : 'fail',
      complianceReason: hasEntryDef
        ? `Function def ${spec.entryPoint} present; sandbox unavailable`
        : `Function def ${spec.entryPoint} missing`,
      correctnessVerdict: 'indeterminate',
      correctnessReason: sandboxResult.error || 'Isolated Python sandbox unavailable; excluded from verified accuracy',
      isCorrect: null,
      testsPassed: 0,
      testsTotal: spec.tests.length,
      lexicalOverlapScore: null
    }, instructionDetails);
  }

  const allPassed = Boolean(sandboxResult.passed);
  const firstFail = sandboxResult.details?.find(d => !d.passed);
  return finalizeL2Outcome(taskClass, {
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
    lexicalOverlapScore: null
  }, instructionDetails);
}

/**
 * Computes ECPC (Gross & Incremental) and Energy per Output Token across Correct Responses.
 * Returns null (UNDEFINED) whenever correctness is false/unverified, never returning 0 J for failed answers.
 * Never clamps signed incremental energy to 0 and never mixes isolated judge_energy_j into the numerator.
 */
export function computeEcpcMetrics(params: {
  totalJoules: number | null | undefined;
  incrementalJoules?: number | null;
  isCorrect: boolean | null;
  completionTokens: number;
}): {
  ecpcJ: number | null;
  ecpcGrossJ: number | null;
  ecpcIncrementalJ: number | null;
  energyPerOutputTokenCorrectResponsesJ: number | null;
  grossJPerOutputToken: number | null;
  incrementalJPerOutputToken: number | null;
  energyPerOutputTokenBasis: 'gross' | 'incremental' | null;
} {
  const { totalJoules, incrementalJoules = null, isCorrect, completionTokens } = params;
  const hasExplicitInvalidGross =
    totalJoules !== null &&
    totalJoules !== undefined &&
    (typeof totalJoules !== 'number' || !Number.isFinite(totalJoules) || totalJoules < 0);
  const hasValidGross =
    typeof totalJoules === 'number' && Number.isFinite(totalJoules) && totalJoules >= 0;
  const hasFiniteInc =
    typeof incrementalJoules === 'number' && Number.isFinite(incrementalJoules);

  if (isCorrect !== true || hasExplicitInvalidGross || (!hasValidGross && !hasFiniteInc)) {
    return {
      ecpcJ: null,
      ecpcGrossJ: null,
      ecpcIncrementalJ: null,
      energyPerOutputTokenCorrectResponsesJ: null,
      grossJPerOutputToken: null,
      incrementalJPerOutputToken: null,
      energyPerOutputTokenBasis: null
    };
  }
  const ecpcGrossJ = hasValidGross ? Number((totalJoules as number).toFixed(3)) : null;
  const ecpcIncrementalJ = hasFiniteInc ? Number((incrementalJoules as number).toFixed(3)) : null;
  const grossJPerOutputToken =
    hasValidGross && completionTokens > 0
      ? Number(((totalJoules as number) / completionTokens).toFixed(4))
      : null;
  const incrementalJPerOutputToken =
    hasFiniteInc && completionTokens > 0
      ? Number(((incrementalJoules as number) / completionTokens).toFixed(4))
      : null;
  const energyPerOutputTokenBasis: 'gross' | 'incremental' | null =
    grossJPerOutputToken !== null
      ? 'gross'
      : incrementalJPerOutputToken !== null && (incrementalJoules as number) >= 0
        ? 'incremental'
        : null;
  const energyPerOutputTokenCorrectResponsesJ =
    grossJPerOutputToken !== null
      ? grossJPerOutputToken
      : energyPerOutputTokenBasis === 'incremental'
        ? incrementalJPerOutputToken
        : null;
  return {
    ecpcJ: ecpcGrossJ,
    ecpcGrossJ,
    ecpcIncrementalJ,
    energyPerOutputTokenCorrectResponsesJ,
    grossJPerOutputToken,
    incrementalJPerOutputToken,
    energyPerOutputTokenBasis
  };
}

export function computeEcpcDistributionStats(values: number[]): {
  count: number;
  mean: number | null;
  median: number | null;
  stdDev: number | null;
} {
  const finite = values.filter(v => Number.isFinite(v));
  const n = finite.length;
  if (n === 0) return { count: 0, mean: null, median: null, stdDev: null };
  const sorted = [...finite].sort((a, b) => a - b);
  const mean = finite.reduce((a, b) => a + b, 0) / n;
  const mid = Math.floor(n / 2);
  const median = n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const stdDev = n > 1
    ? Math.sqrt(finite.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (n - 1))
    : 0;
  return {
    count: n,
    mean: Number(mean.toFixed(3)),
    median: Number(median.toFixed(3)),
    stdDev: Number(stdDev.toFixed(3))
  };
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
  phase: 'idle' | 'prefill' | 'decode' | 'cold_load' | 'warm_up' | 'teardown',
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

  if (phase === 'warm_up') {
    return Number((hardware.idleWatts + dynamicRange * 0.62 * turboPowerScale).toFixed(1));
  }

  if (phase === 'teardown') {
    return Number((hardware.idleWatts + dynamicRange * 0.18 * turboPowerScale).toFixed(1));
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
      standardUncertaintyW: null,
      standardUncertaintyReason: 'autocorrelation_unverified_iid_mad_se_not_gum_qualified',
      conservativeBoundW: Number(semiRange.toFixed(3)),
      uncertaintySemantics: 'conservative_bound_p412',
      estimatorSeAutocorrelationAccounted: false,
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
    standardUncertaintyW: null,
    standardUncertaintyReason: 'autocorrelation_unverified_iid_mad_se_not_gum_qualified',
    conservativeBoundW: Number(uncertaintyWatts.toFixed(3)),
    uncertaintySemantics: 'conservative_bound_p412',
    estimatorSeAutocorrelationAccounted: false,
    isStable,
    statusReason: isStable
      ? `Pre/Post drift (${driftWatts >= 0 ? '+' : ''}${driftWatts.toFixed(2)}W) within quality gate`
      : `Thermal/background drift (${driftWatts >= 0 ? '+' : ''}${driftWatts.toFixed(2)}W) exceeds gate`
  };
}

/**
 * Legacy TS heuristic `0.085 * activeParamsB + 0.12` (ecologits-c5-analytical) was removed in V4.
 * Cloud energy estimation is performed exclusively by the unified Python Tier 1-5 engine.
 * Returns fail-closed UNAVAILABLE so historical imports never emit fabricated joules.
 */
export function estimateCloudServerModelledEnergy(_params: {
  model: OllamaModelInfo;
  promptTokens: number;
  completionTokens: number;
  region?: CarbonGridRegion;
}): { joules: null; uncertaintyJ: null; method: string; unavailableReason: string } {
  return {
    joules: null,
    uncertaintyJ: null,
    method: 'unavailable_removed_heuristic_c5',
    unavailableReason: 'Removed arbitrary 0.085*B+0.12 heuristic; use Python /api/cloud/estimate Tier 1-5 engine.'
  };
}

/**
 * Legacy TS heuristic `durationSeconds * 42_000` (ecologits-video-impacts-c5) was removed in V4.
 * Returns fail-closed UNAVAILABLE unless handled by a verified backend.
 */
export function estimateEcoLogitsVideoImpactEnergy(_params: {
  model: OllamaModelInfo;
  durationSeconds?: number;
}): { joules: null; uncertaintyJ: null; method: string; unavailableReason: string } {
  return {
    joules: null,
    uncertaintyJ: null,
    method: 'unavailable_removed_heuristic_video_c5',
    unavailableReason: 'Removed arbitrary 42 kJ/s video heuristic; requires verified EcoLogits backend.'
  };
}

/**
 * Sole default network profile ID: strictly 'disabled' (unestimated / excluded from boundary — never 0 J).
 */
export const DEFAULT_NETWORK_PROFILE_ID: NetworkProfileId = 'disabled';

/**
 * Locked ordered 6-column network tail block shared identically by Python, Express, and Frontend CSV exports.
 */
export const NETWORK_CSV_TAIL_COLUMNS = [
  'network_profile_id',
  'network_source_doi',
  'network_model_family',
  'network_temporal_status',
  'network_baseload_energy_j',
  'network_dynamic_energy_j'
] as const;

export const NETWORK_MODEL_NON_VALIDATED_LABEL = 'Modello, non validato su hardware';

/**
 * Primary-source-verified network energy profile catalog (1:1 parity with Python VERIFIED_NETWORK_PROFILES).
 * Includes post-2020 profiles (Carbon Trust/DIMPACT 2021 fixed & mobile, SWDM v4 2024 global operational blend),
 * Mytton, Lundén & Malmodin (2024) parametric power model, and pre-2020 profiles tagged historical_legacy.
 */
export const VERIFIED_NETWORK_PROFILES: Record<Exclude<NetworkProfileId, 'custom_explicit'>, NetworkProfileDescriptor> = {
  disabled: {
    profileId: 'disabled',
    version: 'network-profile-v2',
    label: 'Disabled (N/A — non stimata / esclusa dal perimetro)',
    joulesPerByte: null,
    originalValue: null,
    sourceCitation: null,
    doi: null,
    publicationYear: null,
    dataReferenceYear: null,
    pagesOrSection: null,
    networkTechnology: 'none',
    includedBoundary: [],
    excludedComponents: ['all_network_tiers'],
    applicabilityLimits: [
      'Represents unestimated / excluded network boundary (N/A), NEVER 0 J physical consumption.'
    ],
    nonInterchangeableWith: [],
    experimentallyValidated: false,
    modelFamily: 'none',
    temporalStatus: 'default_disabled',
    allocationBasis: 'none',
    technologySpecific: false,
    usageWarning: null
  },
  carbon_trust_2021_fixed: {
    profileId: 'carbon_trust_2021_fixed',
    version: 'network-profile-v2',
    label: 'Carbon Trust / DIMPACT (2021) — Rete Fissa Core + Accesso (0.0065 kWh/GB)',
    joulesPerByte: 0.0000234,
    originalValue: '0.0065 kWh/GB (decimal 1 GB = 10^9 B; Aslan regression extrapolated to 2020)',
    sourceCitation:
      'The Carbon Trust & DIMPACT (June 2021). Carbon impact of video streaming. White Paper (fixed-line regression extrapolation of Aslan et al. 2018 to 2020).',
    doi: null,
    publicationYear: 2021,
    dataReferenceYear: '2020',
    pagesOrSection: 'Carbon Trust White Paper (June 2021), Network Transmission Assumptions (Fixed)',
    networkTechnology: 'Fixed-line wired broadband access + metro/core transmission (UK/EU 2020)',
    includedBoundary: ['fixed_line_wired_access_network', 'metro_and_core_internet_transmission'],
    excludedComponents: [
      'home_wifi_router_cpe_modeled_separately_at_0.025_kwh_per_gb',
      'mobile_cellular_networks',
      'data_centers',
      'end_user_devices'
    ],
    applicabilityLimits: [
      'Attributional average extrapolated from Aslan et al. (2018) to 2020, NOT short-term marginal per-byte energy.',
      'Excludes home Wi-Fi router / CPE (~10 W constant baseload modeled separately).',
      'Not experimentally validated on local hardware.'
    ],
    nonInterchangeableWith: ['carbon_trust_2021_mobile', 'swdm_v4_2024_global_network', 'baliga_2011_public_cloud'],
    experimentallyValidated: false,
    modelFamily: 'volume_based',
    temporalStatus: 'contemporary_post_2020',
    allocationBasis: 'attributional_average',
    technologySpecific: true,
    usageWarning: 'Modello, non validato su hardware — allocazione media attribuzionale rete fissa (escluso router CPE).'
  },
  carbon_trust_2021_mobile: {
    profileId: 'carbon_trust_2021_mobile',
    version: 'network-profile-v2',
    label: 'Carbon Trust / DIMPACT (2021) — Rete Mobile Cellulare (0.1 kWh/GB)',
    joulesPerByte: 0.00036,
    originalValue: '0.1 kWh/GB (decimal 1 GB = 10^9 B; mobile cellular RAN + core)',
    sourceCitation:
      'The Carbon Trust & DIMPACT (June 2021), Carbon impact of video streaming, citing Pihkola, H., Hongisto, M., Apilo, O., Lasanen, M., & Vatanen, S. (2018). Evaluating the Energy Consumption of Mobile Data Transfer. Sustainability, 10(7), 2494.',
    doi: '10.3390/su10072494',
    publicationYear: 2021,
    dataReferenceYear: '2017-2020',
    pagesOrSection: 'Carbon Trust White Paper (2021) & Sustainability 10(7), 2494 (2018)',
    networkTechnology: 'Mobile cellular radio access network (RAN base stations) + mobile core/backhaul',
    includedBoundary: ['mobile_cellular_ran_base_stations', 'mobile_core_and_backhaul'],
    excludedComponents: ['fixed_broadband_networks', 'home_wifi_router_cpe', 'data_centers', 'end_user_devices'],
    applicabilityLimits: [
      'Attributional average dominated by mobile RAN base station idle power, NOT short-term marginal energy.',
      'Reflects 3G/4G/early-5G operator averages; varies strongly across cell density and 5G deployment maturity.',
      'Not experimentally validated on local hardware.'
    ],
    nonInterchangeableWith: [
      'carbon_trust_2021_fixed',
      'swdm_v4_2024_global_network',
      'aslan_2018_fixed_2015',
      'baliga_2011_public_cloud'
    ],
    experimentallyValidated: false,
    modelFamily: 'volume_based',
    temporalStatus: 'contemporary_post_2020',
    allocationBasis: 'attributional_average',
    technologySpecific: true,
    usageWarning: 'Modello, non validato su hardware — allocazione media attribuzionale rete mobile cellulare (RAN + core).'
  },
  swdm_v4_2024_global_network: {
    profileId: 'swdm_v4_2024_global_network',
    version: 'network-profile-v2',
    label: 'SWDM v4 (2024) — Media Globale Operativa Reti (0.059 kWh/GB, fisso+mobile)',
    joulesPerByte: 0.0002124,
    originalValue: '0.059 kWh/GB operational networks (310 TWh / 5.29 ZB, decimal 1 GB = 10^9 B, 2022 data)',
    sourceCitation:
      'Sustainable Web Design Model Version 4 (2024, The Green Web Foundation / Wholegrain Digital), synthesizing IEA (2022), ITU (2022) and Malmodin, J., Lövehagen, N., Bergmark, P., & Lundén, D. (2024). ICT sector electricity consumption and greenhouse gas emissions - 2020 outcome. Telecommunications Policy, 48(3), 102701.',
    doi: '10.1016/j.telpol.2023.102701',
    publicationYear: 2024,
    dataReferenceYear: '2022',
    pagesOrSection: 'SWDM v4 Methodology (2024), Operational Networks Segment (0.059 kWh/GB)',
    networkTechnology: 'Global macro blend of fixed-line broadband, Wi-Fi, and mobile cellular (3G/4G/5G) networks',
    includedBoundary: ['global_blended_fixed_and_mobile_operational_networks'],
    excludedComponents: [
      'data_centers_0.055_kwh_per_gb',
      'end_user_devices_0.080_kwh_per_gb',
      'network_embodied_energy_0.013_kwh_per_gb'
    ],
    applicabilityLimits: [
      'GLOBAL MACRO BLEND (fixed + Wi-Fi + mobile): CANNOT be used to isolate fixed fiber vs mobile 4G/5G.',
      'Top-down attributional average (310 TWh / 5.29 ZB), NOT short-term marginal per-byte energy.',
      'Not experimentally validated on local hardware.'
    ],
    nonInterchangeableWith: [
      'carbon_trust_2021_fixed',
      'carbon_trust_2021_mobile',
      'aslan_2018_fixed_2015',
      'baliga_2011_public_cloud'
    ],
    experimentallyValidated: false,
    modelFamily: 'volume_based',
    temporalStatus: 'contemporary_post_2020',
    allocationBasis: 'attributional_average',
    technologySpecific: false,
    usageWarning:
      'Media globale mista (fisso + Wi-Fi + mobile): NON utilizzabile per isolare fibra o rete mobile; per tecnologie specifiche usare Carbon Trust Fisso/Mobile o Power Model 2024.'
  },
  mytton_2024_power_model: {
    profileId: 'mytton_2024_power_model',
    version: 'network-power-model-v1',
    label: 'Mytton, Lundén & Malmodin (2024) — Power Model Time-Based [E=(Pb+Pu*R)*dt]',
    joulesPerByte: null,
    originalValue: 'E_net = (P_b [W] + P_u [W/Mbps] * R [Mbps]) * duration [s] (explicit caller parameters)',
    sourceCitation:
      'Mytton, D., Lundén, D., & Malmodin, J. (2024). Network energy use not directly proportional to data volume: The power model approach for more reliable network energy consumption calculations. Journal of Industrial Ecology, 28(4), 966-980.',
    doi: '10.1111/jiec.13512',
    publicationYear: 2024,
    dataReferenceYear: '2020-2024',
    pagesOrSection: 'Vol. 28, Issue 4, pp. 966-980',
    networkTechnology: 'Parametric power-based model (fixed broadband, CPE, or mobile — boundary declared by user)',
    includedBoundary: ['user_declared_baseload_power_allocation_w', 'user_declared_dynamic_throughput_slope_w_per_mbps'],
    excludedComponents: ['unmeasured_hardware_sensors', 'unverified_universal_watt_presets'],
    applicabilityLimits: [
      'Modello, non validato su hardware (qualifiedForGum = false).',
      'Requires explicit caller-supplied P_b (W) and P_u (W/Mbps) with declared access/CPE boundary.',
      'Decouples static baseload energy (P_b * dt) from traffic-dependent dynamic energy (P_u * 8*B / 1e6).'
    ],
    nonInterchangeableWith: [
      'carbon_trust_2021_fixed',
      'carbon_trust_2021_mobile',
      'swdm_v4_2024_global_network',
      'aslan_2018_fixed_2015',
      'baliga_2011_public_cloud'
    ],
    experimentallyValidated: false,
    modelFamily: 'power_model',
    temporalStatus: 'parametric_2024',
    allocationBasis: 'power_time_model',
    technologySpecific: true,
    usageWarning: 'Modello, non validato su hardware (qualifiedForGum = false): stima parametrica da P_b, P_u e durata.'
  },
  aslan_2018_fixed_2015: {
    profileId: 'aslan_2018_fixed_2015',
    version: 'network-profile-v1',
    label: '[Legacy 2015] Aslan et al. (2018) — Fixed Core + Access (0.06 kWh/GB)',
    joulesPerByte: 0.000216,
    originalValue: '0.06 kWh/GB (decimal 1 GB = 10^9 B; 2015 representative value)',
    sourceCitation:
      'Aslan, J., Mayers, K., Koomey, J. G., & France, C. (2018). Electricity Intensity of Internet Data Transmission: Untangling the Estimates. Journal of Industrial Ecology, 22(4), 785-798.',
    doi: '10.1111/jiec.12630',
    publicationYear: 2018,
    dataReferenceYear: '2015',
    pagesOrSection: 'Vol. 22, Issue 4, pp. 785-798',
    networkTechnology: 'Fixed-line Internet access + metro/core transmission (developed countries, 2015)',
    includedBoundary: ['fixed_line_access_network', 'metro_and_core_internet_transmission'],
    excludedComponents: ['end_user_devices', 'data_centers', 'mobile_cellular_radio_access'],
    applicabilityLimits: [
      'HISTORICAL LEGACY (2015 snapshot); fixed-line intensity historically halved roughly every 2 years (2000-2015).',
      'Not experimentally validated on contemporary post-2020 fiber networks.',
      'Boundary includes fixed-line access and is NOT interchangeable with Baliga et al. (2011).'
    ],
    nonInterchangeableWith: ['baliga_2011_public_cloud', 'carbon_trust_2021_mobile'],
    experimentallyValidated: false,
    modelFamily: 'volume_based',
    temporalStatus: 'historical_legacy',
    allocationBasis: 'attributional_average',
    technologySpecific: true,
    usageWarning: 'Profilo storico pre-2020 (historical_legacy, dati 2015): non usare come stima contemporanea.'
  },
  baliga_2011_public_cloud: {
    profileId: 'baliga_2011_public_cloud',
    version: 'network-profile-v1',
    label: '[Legacy 2011] Baliga et al. (2011) — Public Cloud Transport & Switching (2.7 µJ/bit, escl. PON)',
    joulesPerByte: 0.0000216,
    originalValue: '2.7 µJ/bit (public cloud transport & switching model; 21.6 µJ/byte, ~0.006 kWh/GB decimal)',
    sourceCitation:
      'Baliga, J., Ayre, R. W. A., Hinton, K., & Tucker, R. S. (2011). Green Cloud Computing: Balancing Energy in Processing, Storage, and Transport. Proceedings of the IEEE, 99(1), 149-167.',
    doi: '10.1109/JPROC.2010.2060451',
    publicationYear: 2011,
    dataReferenceYear: '2010-2011',
    pagesOrSection: 'Vol. 99, Issue 1, pp. 149-167 (Public Cloud Transport & Switching section)',
    networkTechnology: 'Public-cloud Internet transport & switching (edge/core routers, switches, optical links)',
    includedBoundary: ['public_cloud_transport_links', 'edge_and_core_routing_and_switching'],
    excludedComponents: [
      'pon_access_network_explicitly_excluded_as_traffic_independent',
      'client_pc_hardware',
      'datacenter_compute_and_storage'
    ],
    applicabilityLimits: [
      'HISTORICAL LEGACY (2010-2011 analytical equipment model); PON access network is explicitly excluded from per-bit calculations as traffic-independent.',
      'Not experimentally validated on modern networks.',
      'Boundary excludes access network and is NOT interchangeable with Aslan et al. (2018).'
    ],
    nonInterchangeableWith: ['aslan_2018_fixed_2015', 'carbon_trust_2021_fixed', 'carbon_trust_2021_mobile'],
    experimentallyValidated: false,
    modelFamily: 'volume_based',
    temporalStatus: 'historical_legacy',
    allocationBasis: 'attributional_average',
    technologySpecific: true,
    usageWarning: 'Profilo storico pre-2020 (historical_legacy, modello 2010-2011, esclusa PON): non usare come stima contemporanea.'
  }
};

/**
 * Evaluates Mytton, Lundén & Malmodin (2024) time-and-power model:
 *   E_net = (P_b + P_u * R_Mbps) * durationSec
 * Always marked modelled, experimentallyValidated = false, qualifiedForGum = false.
 */
export function estimateNetworkPowerModelEnergy(
  requestBytes: number,
  responseBytes: number,
  params: NetworkPowerModelParams
): TypedEnergyEstimand {
  const totalBytes = Math.max(0, requestBytes + responseBytes);
  const { baseloadPowerW, dynamicWPerMbps = 0, durationSec, scopeNote } = params;
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    throw new Error('durationSec must be finite and strictly positive for Mytton (2024) power model');
  }
  if (!Number.isFinite(baseloadPowerW) || baseloadPowerW < 0) {
    throw new Error('baseloadPowerW must be finite and non-negative for Mytton (2024) power model');
  }
  if (!Number.isFinite(dynamicWPerMbps) || dynamicWPerMbps < 0) {
    throw new Error('dynamicWPerMbps must be finite and non-negative for Mytton (2024) power model');
  }

  const profile = VERIFIED_NETWORK_PROFILES.mytton_2024_power_model;
  const effectiveBitrateMbps = (totalBytes * 8) / (durationSec * 1_000_000);
  const baseloadEnergyJ = Number((baseloadPowerW * durationSec).toFixed(6));
  const dynamicEnergyJ = Number((dynamicWPerMbps * effectiveBitrateMbps * durationSec).toFixed(6));
  const joules = Number((baseloadEnergyJ + dynamicEnergyJ).toFixed(6));

  return {
    kind: 'modelled',
    domain: 'network_nic',
    method: 'network-power-model:mytton_2024_power_model',
    joules,
    uncertaintyJ: null,
    status: 'QUALIFIED',
    uncertaintySemantics: 'unavailable',
    coverageFactorK: null,
    qualifiedForGum: false,
    uncertaintyMethod: 'none',
    networkProfile: {
      profileId: 'mytton_2024_power_model',
      version: profile.version,
      doi: profile.doi,
      joulesPerByte: null,
      sourceCitation: profile.sourceCitation,
      scopeNote: scopeNote || 'user_declared_power_model_boundary',
      modelFamily: 'power_model',
      temporalStatus: 'parametric_2024',
      allocationBasis: 'power_time_model',
      technologySpecific: true,
      experimentallyValidated: false,
      modelLabel: NETWORK_MODEL_NON_VALIDATED_LABEL,
      usageWarning: profile.usageWarning,
      baseloadPowerW,
      dynamicWPerMbps,
      effectiveBitrateMbps: Number(effectiveBitrateMbps.toFixed(6)),
      baseloadEnergyJ,
      dynamicEnergyJ
    }
  };
}

/**
 * Estimates wide-area network transport energy strictly in domain 'network_nic'.
 * Default profile is strictly 'disabled' (returns null — unestimated / excluded, NEVER 0 J).
 * Supports both volume_based profiles and Mytton, Lundén & Malmodin (2024) power_model.
 */
export function estimateNetworkTransferEnergy(
  requestBytes: number,
  responseBytes: number,
  options?: {
    profileId?: NetworkProfileId;
    joulesPerByte?: number;
    sourceCitation?: string;
    doi?: string;
    scopeNote?: string;
    method?: string;
    powerModel?: NetworkPowerModelParams;
  }
): TypedEnergyEstimand | null {
  const resolvedProfileId: NetworkProfileId =
    options?.profileId ??
    (options?.powerModel !== undefined
      ? 'mytton_2024_power_model'
      : options?.joulesPerByte !== undefined
        ? 'custom_explicit'
        : DEFAULT_NETWORK_PROFILE_ID);

  if (resolvedProfileId === 'disabled') {
    return null;
  }

  if (resolvedProfileId === 'mytton_2024_power_model') {
    if (!options?.powerModel) {
      throw new Error('powerModel parameters (baseloadPowerW, durationSec) are required when profileId === "mytton_2024_power_model"');
    }
    return estimateNetworkPowerModelEnergy(requestBytes, responseBytes, options.powerModel);
  }

  const totalBytes = Math.max(0, requestBytes + responseBytes);
  let joulesPerByte: number;
  let version = 'network-profile-v2';
  let doi: string | null = options?.doi ?? null;
  let sourceCitation: string | null = options?.sourceCitation ?? null;
  let scopeNote = options?.scopeNote;
  const method = options?.method || `network-modelled:${resolvedProfileId}`;
  let modelFamily: NetworkModelFamily = 'volume_based';
  let temporalStatus: NetworkTemporalStatus = 'user_supplied';
  let technologySpecific = true;
  let usageWarning: string | null = NETWORK_MODEL_NON_VALIDATED_LABEL;

  if (resolvedProfileId === 'custom_explicit') {
    if (
      options?.joulesPerByte === undefined ||
      !Number.isFinite(options.joulesPerByte) ||
      options.joulesPerByte < 0
    ) {
      throw new Error('custom_explicit network profile requires a finite non-negative joulesPerByte');
    }
    joulesPerByte = options.joulesPerByte;
    version = 'network-custom-v1';
  } else {
    const profile = VERIFIED_NETWORK_PROFILES[resolvedProfileId];
    if (!profile || profile.joulesPerByte === null) {
      return null;
    }
    joulesPerByte = profile.joulesPerByte;
    version = profile.version;
    doi = profile.doi;
    sourceCitation = profile.sourceCitation;
    modelFamily = profile.modelFamily;
    temporalStatus = profile.temporalStatus;
    technologySpecific = profile.technologySpecific;
    usageWarning = profile.usageWarning;
    scopeNote = `included=${profile.includedBoundary.join(',')};excluded=${profile.excludedComponents.join(',')}`;
  }

  const joules = Number((totalBytes * joulesPerByte).toFixed(6));
  return {
    kind: 'modelled',
    domain: 'network_nic',
    method,
    joules,
    uncertaintyJ: null,
    status: 'QUALIFIED',
    uncertaintySemantics: 'unavailable',
    coverageFactorK: null,
    qualifiedForGum: false,
    uncertaintyMethod: 'none',
    networkProfile: {
      profileId: resolvedProfileId,
      version,
      doi,
      joulesPerByte,
      sourceCitation,
      scopeNote,
      modelFamily,
      temporalStatus,
      allocationBasis: 'attributional_average',
      technologySpecific,
      experimentallyValidated: false,
      modelLabel: NETWORK_MODEL_NON_VALIDATED_LABEL,
      usageWarning,
      baseloadPowerW: null,
      dynamicWPerMbps: null,
      effectiveBitrateMbps: null,
      baseloadEnergyJ: null,
      dynamicEnergyJ: null
    }
  };
}

/**
 * Opt-in GUM Type B rectangular conversion: u = a / sqrt(3).
 * Strictly requires documentedDistribution === 'rectangular'; never infer from P4.12 semi-ranges.
 */
export function rectangularSemiRangeToStandardU(
  halfWidth: number,
  documentedDistribution: string
): number {
  if (documentedDistribution !== 'rectangular') {
    throw new Error("a/sqrt(3) conversion is only valid when documentedDistribution === 'rectangular'");
  }
  if (!Number.isFinite(halfWidth) || halfWidth < 0) {
    throw new Error('halfWidth must be finite and non-negative');
  }
  return halfWidth / Math.sqrt(3);
}

/**
 * Strict dual-channel incremental uncertainty propagator (1:1 parity with Python
 * casualwatt.protocol.gating.propagate_dual_incremental_uncertainty).
 *
 * Invariant: if EITHER gross or baseline component is missing or unqualified, BOTH
 * standardUncertaintyJ and conservativeBoundJ MUST be null. Available single components
 * are isolated in explicitly named partial fields and never promoted to totals.
 */
export function propagateDualIncrementalUncertainty(params: {
  durationSec: number;
  grossStandardUncertaintyJ?: number | null;
  grossQualifiedForGum?: boolean;
  baselineStandardUncertaintyW?: number | null;
  baselineQualifiedForGum?: boolean;
  grossConservativeBoundJ?: number | null;
  baselineConservativeBoundW?: number | null;
  grossUnqualifiedUncertaintyJ?: number | null;
  independenceAssumed?: boolean;
}): IncrementalUncertaintyBudget {
  const {
    durationSec,
    grossStandardUncertaintyJ = null,
    grossQualifiedForGum = false,
    baselineStandardUncertaintyW = null,
    baselineQualifiedForGum = false,
    grossConservativeBoundJ = null,
    baselineConservativeBoundW = null,
    grossUnqualifiedUncertaintyJ = null,
    independenceAssumed = true
  } = params;

  const reasons: string[] = [];
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    return {
      standardUncertaintyJ: null,
      conservativeBoundJ: null,
      partialBaselineStandardUncertaintyJ: null,
      partialBaselineConservativeBoundJ: null,
      partialGrossStandardUncertaintyJ: null,
      partialGrossConservativeBoundJ: null,
      partialGrossUnqualifiedUncertaintyJ: null,
      independenceAssumed,
      gumPropagationMethod: 'unavailable_invalid_duration',
      boundPropagationMethod: 'unavailable_invalid_duration',
      reasons: ['invalid_non_positive_duration']
    };
  }

  const clean = (v: number | null | undefined): number | null => {
    if (v === null || v === undefined || !Number.isFinite(v)) return null;
    return Math.abs(v);
  };

  const gStd = grossQualifiedForGum ? clean(grossStandardUncertaintyJ) : null;
  const bStdW = baselineQualifiedForGum ? clean(baselineStandardUncertaintyW) : null;
  const pBStd = bStdW !== null ? bStdW * durationSec : null;

  const gBnd = clean(grossConservativeBoundJ);
  const bBndW = clean(baselineConservativeBoundW);
  const pBBnd = bBndW !== null ? bBndW * durationSec : null;

  let gUnq = clean(grossUnqualifiedUncertaintyJ);
  if (gUnq === null && grossStandardUncertaintyJ !== null && !grossQualifiedForGum) {
    gUnq = clean(grossStandardUncertaintyJ);
  }

  let totalStd: number | null = null;
  let gumMethod = 'unavailable_partial_or_unqualified';
  if (gStd !== null && pBStd !== null && independenceAssumed) {
    totalStd = Math.hypot(gStd, pBStd);
    gumMethod = 'gum_rss_k1_independent';
  } else {
    if (gStd === null) reasons.push('gross_uncertainty_missing_or_unqualified_for_gum');
    if (pBStd === null) reasons.push('baseline_standard_uncertainty_missing_or_unqualified_for_gum');
    if (!independenceAssumed) reasons.push('independence_not_assumed_covariance_required');
  }

  let totalBnd: number | null = null;
  let boundMethod = 'unavailable_missing_component_bound';
  if (gBnd !== null && pBBnd !== null) {
    totalBnd = gBnd + pBBnd;
    boundMethod = 'prudential_linear_sum_no_independence_assumed';
  } else {
    if (gBnd === null) reasons.push('gross_conservative_bound_unavailable');
    if (pBBnd === null) reasons.push('baseline_conservative_bound_unavailable');
  }

  return {
    standardUncertaintyJ: totalStd,
    conservativeBoundJ: totalBnd,
    partialBaselineStandardUncertaintyJ: pBStd,
    partialBaselineConservativeBoundJ: pBBnd,
    partialGrossStandardUncertaintyJ: gStd,
    partialGrossConservativeBoundJ: gBnd,
    partialGrossUnqualifiedUncertaintyJ: gUnq,
    independenceAssumed,
    gumPropagationMethod: gumMethod,
    boundPropagationMethod: boundMethod,
    reasons
  };
}

/**
 * Combined scalar RSS propagator requiring BOTH gross and baseline uncertainty components.
 * Fail-closed parity with Python ``propagate_incremental_uncertainty_j``: never promotes a
 * single partial component to a total incremental uncertainty.
 */
export function propagateIncrementalUncertaintyJ(
  grossUncertaintyJ: number | null,
  baselineUncertaintyW: number | null,
  durationSec: number
): number | null {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return null;
  if (
    grossUncertaintyJ === null ||
    baselineUncertaintyW === null ||
    !Number.isFinite(grossUncertaintyJ) ||
    !Number.isFinite(baselineUncertaintyW)
  ) {
    return null;
  }
  return Math.hypot(Math.abs(grossUncertaintyJ), Math.abs(baselineUncertaintyW) * durationSec);
}

/**
 * Energy per total token: E / (N_in + N_out) [J/tok]. Null when denominator <= 0.
 */
export function computeJoulesPerTotalToken(energyJ: number | null, totalTokens: number | null): number | null {
  if (
    energyJ === null ||
    totalTokens === null ||
    !Number.isFinite(energyJ) ||
    !Number.isFinite(totalTokens) ||
    totalTokens <= 0
  ) {
    return null;
  }
  return Number((energyJ / totalTokens).toFixed(9));
}

/**
 * Energy per output token: E / N_out [J/tok]. Null when denominator <= 0.
 */
export function computeJoulesPerOutputToken(energyJ: number | null, outputTokens: number | null): number | null {
  if (
    energyJ === null ||
    outputTokens === null ||
    !Number.isFinite(energyJ) ||
    !Number.isFinite(outputTokens) ||
    outputTokens <= 0
  ) {
    return null;
  }
  return Number((energyJ / outputTokens).toFixed(9));
}

/**
 * Computes Energy-Delay Product: EDP = E * dt [J*s].
 */
export function computeEdpJS(energyJ: number | null, durationSec: number | null): number | null {
  if (
    energyJ === null ||
    durationSec === null ||
    !Number.isFinite(energyJ) ||
    !Number.isFinite(durationSec) ||
    durationSec <= 0
  ) {
    return null;
  }
  return Number((energyJ * durationSec).toFixed(6));
}

/**
 * Computes Energy-Delay Squared Product: ED2P = E * dt^2 [J*s^2].
 */
export function computeEd2pJS2(energyJ: number | null, durationSec: number | null): number | null {
  if (
    energyJ === null ||
    durationSec === null ||
    !Number.isFinite(energyJ) ||
    !Number.isFinite(durationSec) ||
    durationSec <= 0
  ) {
    return null;
  }
  return Number((energyJ * durationSec * durationSec).toFixed(6));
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
  measuredGrossUncertaintyJ?: number | null;
  measuredGrossUncertaintyQualifiedForGum?: boolean;
  measuredGrossCoverageK?: number | null;
  measuredGrossUncertaintyMethod?: string;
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
    measuredGrossUncertaintyJ,
    measuredGrossUncertaintyQualifiedForGum = false,
    measuredGrossCoverageK = null,
    measuredGrossUncertaintyMethod,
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

  // Gross uncertainty qualification: preserve real bridge values only; never invent 2% / 12% fallbacks.
  const hasBridgeGrossUncertainty =
    isLiveHardwareMeter &&
    measuredGrossUncertaintyJ !== undefined &&
    measuredGrossUncertaintyJ !== null &&
    Number.isFinite(measuredGrossUncertaintyJ);

  const grossUncertaintyJ: number | null = hasBridgeGrossUncertainty
    ? Number(Math.abs(measuredGrossUncertaintyJ).toFixed(3))
    : null;

  const grossQualifiedForGum = Boolean(
    hasBridgeGrossUncertainty &&
      measuredGrossUncertaintyQualifiedForGum &&
      measuredGrossCoverageK === 1
  );
  const grossUncertaintySemantics: UncertaintySemantics = hasBridgeGrossUncertainty
    ? grossQualifiedForGum
      ? 'gum_standard_k1'
      : 'sensor_reported_unqualified'
    : 'unavailable';
  const grossUncertaintyMethod = hasBridgeGrossUncertainty
    ? measuredGrossUncertaintyMethod || 'counter_rss_unqualified'
    : isLiveHardwareMeter
      ? 'unavailable_sensor_uncertainty'
      : 'unavailable_model_uncertainty';

  const baselineStdW = baselineEvidence.standardUncertaintyW ?? null;
  const baselineBoundW = baselineEvidence.conservativeBoundW ?? baselineEvidence.uncertaintyWatts;

  const dualBudget = propagateDualIncrementalUncertainty({
    durationSec: totalDurationSec,
    grossStandardUncertaintyJ: grossQualifiedForGum ? grossUncertaintyJ : null,
    grossQualifiedForGum,
    baselineStandardUncertaintyW: baselineStdW,
    baselineQualifiedForGum: baselineStdW !== null,
    grossConservativeBoundJ: null,
    baselineConservativeBoundW: baselineBoundW,
    grossUnqualifiedUncertaintyJ: grossQualifiedForGum ? null : grossUncertaintyJ,
    independenceAssumed: true
  });

  const incrementalUncertaintyJ =
    dualBudget.standardUncertaintyJ !== null
      ? Number(dualBudget.standardUncertaintyJ.toFixed(3))
      : null;
  const edpJS = computeEdpJS(grossJoules, totalDurationSec) ?? 0;
  const ed2pJS2 = computeEd2pJS2(grossJoules, totalDurationSec) ?? 0;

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
    uncertaintyJ: grossUncertaintyJ,
    status: baseStatus,
    uncertaintySemantics: grossUncertaintySemantics,
    coverageFactorK: grossQualifiedForGum ? 1 : null,
    qualifiedForGum: grossQualifiedForGum,
    uncertaintyMethod: grossUncertaintyMethod,
    standardUncertaintyJ: grossQualifiedForGum ? grossUncertaintyJ : null,
    conservativeBoundJ: null,
    partialGrossUncertaintyJ: grossUncertaintyJ
  };

  const incSignal = classifyIncrementalEnergySignal({
    grossEnergyJ: grossJoules,
    incrementalEnergyJ: rawIncrementalJ,
    incrementalUncertaintyJ:
      dualBudget.standardUncertaintyJ ?? dualBudget.conservativeBoundJ ?? null
  });

  const incrementalEnergy: TypedEnergyEstimand = {
    kind: 'derived',
    domain,
    method: baselineEvidence.protocol,
    joules: rawIncrementalJ,
    uncertaintyJ: incrementalUncertaintyJ,
    status: incStatus,
    uncertaintySemantics: dualBudget.standardUncertaintyJ !== null ? 'gum_standard_k1' : 'partial_or_unqualified',
    coverageFactorK: dualBudget.standardUncertaintyJ !== null ? 1 : null,
    qualifiedForGum: dualBudget.standardUncertaintyJ !== null,
    uncertaintyMethod: dualBudget.gumPropagationMethod,
    standardUncertaintyJ: dualBudget.standardUncertaintyJ,
    conservativeBoundJ: dualBudget.conservativeBoundJ,
    partialBaselineStandardUncertaintyJ: dualBudget.partialBaselineStandardUncertaintyJ,
    partialBaselineConservativeBoundJ:
      dualBudget.partialBaselineConservativeBoundJ !== null
        ? Number(dualBudget.partialBaselineConservativeBoundJ.toFixed(3))
        : null,
    partialGrossUncertaintyJ: dualBudget.partialGrossUnqualifiedUncertaintyJ,
    uncertaintyBudget: dualBudget,
    incrementalBelowNoiseFloor: incSignal.incrementalBelowNoiseFloor,
    incrementalSignalStatus: incSignal.incrementalSignalStatus
  };

  const allocRatio = envMode === 'quiet_lab' ? 0.96 : 0.88;
  const allocatedEnergy: TypedEnergyEstimand = {
    kind: 'allocated',
    domain,
    method: 'process-tree-pid-share',
    joules: Number((rawIncrementalJ * allocRatio).toFixed(3)),
    uncertaintyJ: null,
    status: incStatus,
    uncertaintySemantics: 'unavailable',
    coverageFactorK: null,
    qualifiedForGum: false
  };

  // Never attach fabricated remote cloud C5 estimates to local runs.
  const cloudModelledEnergy: TypedEnergyEstimand | null = null;

  const judgeEnergy: TypedEnergyEstimand | null = judgeEnergyJ !== null
    ? {
        kind: 'modelled',
        domain,
        method: 'isolated-judge-boundary',
        joules: judgeEnergyJ,
        uncertaintyJ: null,
        status: 'QUALIFIED',
        uncertaintySemantics: 'unavailable',
        coverageFactorK: null,
        qualifiedForGum: false
      }
    : null;

  const totalWattHours = Number((grossJoules / 3600).toFixed(6));
  const whPerToken = totalTokens > 0 ? Number((totalWattHours / totalTokens).toFixed(8)) : 0;
  const joulesPerTotalToken = computeJoulesPerTotalToken(grossJoules, totalTokens);
  const joulesPerOutputToken = computeJoulesPerOutputToken(grossJoules, completionTokens);
  const joulesPerToken = joulesPerTotalToken !== null ? Number(joulesPerTotalToken.toFixed(4)) : 0;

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
    edpJS,
    ed2pJS2,
    totalWattHours,
    whPerToken,
    joulesPerToken,
    joulesPerTotalToken,
    joulesPerOutputToken,
    cost,
    co2Grams,
    equivalencies
  };
}

function logGamma(z: number): number {
  // Lanczos approximation (g=7, 9 terms) accurate to ~1e-13 for Re(z) > 0
  const p = [
    0.99999999999980993,
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.9843695780195716e-6,
    1.5056327351493116e-7
  ];
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  const zm = z - 1;
  let x = p[0];
  for (let i = 1; i < p.length; i++) {
    x += p[i] / (zm + i);
  }
  const t = zm + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (zm + 0.5) * Math.log(t) - t + Math.log(x);
}

function betacf(a: number, b: number, x: number): number {
  const maxIter = 200;
  const eps = 3e-12;
  const fpmin = 1e-30;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < fpmin) d = fpmin;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= maxIter; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < fpmin) d = fpmin;
    c = 1 + aa / c;
    if (Math.abs(c) < fpmin) c = fpmin;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < fpmin) d = fpmin;
    c = 1 + aa / c;
    if (Math.abs(c) < fpmin) c = fpmin;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < eps) break;
  }
  return h;
}

function regularizedIncompleteBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(
    logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x)
  );
  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betacf(a, b, x)) / a;
  }
  return 1 - (bt * betacf(b, a, 1 - x)) / b;
}

function betaQuantile(prob: number, a: number, b: number): number {
  if (prob <= 0) return 0;
  if (prob >= 1) return 1;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 80; i++) {
    const mid = 0.5 * (lo + hi);
    const cdf = regularizedIncompleteBeta(mid, a, b);
    if (cdf < prob) {
      lo = mid;
    } else {
      hi = mid;
    }
    if (hi - lo < 1e-10) break;
  }
  return 0.5 * (lo + hi);
}

/**
 * Exact two-sided Clopper-Pearson binomial confidence interval.
 * Strictly returns null when trials <= 0 or inputs are invalid (MAEF v1.0.1 Section 2.2).
 */
export function clopperPearsonInterval(
  successes: number,
  trials: number,
  confidence = 0.95
): [number, number] | null {
  if (trials <= 0 || successes < 0 || successes > trials || confidence <= 0 || confidence >= 1) {
    return null;
  }
  const alpha = 1 - confidence;
  const low = successes === 0 ? 0.0 : betaQuantile(alpha / 2, successes, trials - successes + 1);
  const high = successes === trials ? 1.0 : betaQuantile(1 - alpha / 2, successes + 1, trials - successes);
  return [
    Number(Math.max(0, low).toFixed(4)),
    Number(Math.min(1, high).toFixed(4))
  ];
}

/**
 * Null-safe two-sided Wilson score binomial confidence interval (returns null on trials <= 0).
 */
export function wilsonScoreInterval(
  successes: number,
  trials: number,
  confidence = 0.95
): [number, number] | null {
  if (trials <= 0 || successes < 0 || successes > trials || confidence <= 0 || confidence >= 1) {
    return null;
  }
  // Standard normal z for 95% (default) or common confidence levels
  const z =
    Math.abs(confidence - 0.95) < 1e-9
      ? 1.959963984540054
      : Math.abs(confidence - 0.99) < 1e-9
        ? 2.5758293035489004
        : Math.abs(confidence - 0.90) < 1e-9
          ? 1.6448536269514722
          : 1.959963984540054;
  const p = successes / trials;
  const z2 = z * z;
  const denom = 1 + z2 / trials;
  const center = (p + z2 / (2 * trials)) / denom;
  const halfWidth = (z * Math.sqrt((p * (1 - p) + z2 / (4 * trials)) / trials)) / denom;
  return [
    Number(Math.max(0, center - halfWidth).toFixed(4)),
    Number(Math.min(1, center + halfWidth).toFixed(4))
  ];
}

/**
 * MAEF v1.0.1 Section 2.2 CI selector:
 * - Zero denominator -> null (never [0, 0] or [0, 1])
 * - Clopper-Pearson exact when forceExact OR trials < 30 OR extreme rate (k=0, k=n, p<0.05, p>0.95)
 * - Wilson score otherwise
 */
export function computeProportionCI(
  successes: number,
  trials: number,
  options?: { confidence?: number; forceExact?: boolean }
): MaefProportionCI | null {
  if (trials <= 0 || successes < 0 || successes > trials) return null;
  const confidence = options?.confidence ?? 0.95;
  const pHat = successes / trials;
  const useExact =
    Boolean(options?.forceExact) ||
    trials < 30 ||
    successes === 0 ||
    successes === trials ||
    pHat < 0.05 ||
    pHat > 0.95;
  const interval = useExact
    ? clopperPearsonInterval(successes, trials, confidence)
    : wilsonScoreInterval(successes, trials, confidence);
  if (!interval) return null;
  return {
    estimate: Number(pHat.toFixed(4)),
    low: interval[0],
    high: interval[1],
    successes,
    trials,
    confidence,
    method: useExact ? 'clopper_pearson' : 'wilson'
  };
}

/**
 * Legacy helper retained for backward compatibility; prefer `computeProportionCI` or `wilsonScoreInterval`.
 */
export function wilsonScoreInterval95(successes: number, total: number): [number, number] {
  const interval = wilsonScoreInterval(successes, total, 0.95);
  return interval ?? [0, 0];
}

/**
 * MAEF v1.0.1 Section 2.3: Classifies signed incremental energy (E_gross - E_baseline)
 * without ever clamping negative values to 0.
 */
export function classifyIncrementalEnergySignal(params: {
  grossEnergyJ: number | null;
  incrementalEnergyJ: number | null;
  incrementalUncertaintyJ?: number | null;
}): {
  incrementalEnergyJ: number | null;
  incrementalEnergyUncertaintyJ: number | null;
  incrementalBelowNoiseFloor: boolean;
  incrementalSignalStatus: IncrementalSignalStatus;
} {
  const { grossEnergyJ, incrementalEnergyJ, incrementalUncertaintyJ = null } = params;
  const u =
    typeof incrementalUncertaintyJ === 'number' && Number.isFinite(incrementalUncertaintyJ) && incrementalUncertaintyJ >= 0
      ? Number(incrementalUncertaintyJ.toFixed(4))
      : null;

  if (
    typeof incrementalEnergyJ !== 'number' ||
    !Number.isFinite(incrementalEnergyJ) ||
    (grossEnergyJ !== null && (!Number.isFinite(grossEnergyJ) || grossEnergyJ < 0))
  ) {
    return {
      incrementalEnergyJ: null,
      incrementalEnergyUncertaintyJ: u,
      incrementalBelowNoiseFloor: false,
      incrementalSignalStatus: 'unavailable'
    };
  }

  const signedVal = Number(incrementalEnergyJ.toFixed(4));
  if (signedVal <= 0) {
    return {
      incrementalEnergyJ: signedVal,
      incrementalEnergyUncertaintyJ: u,
      incrementalBelowNoiseFloor: true,
      incrementalSignalStatus: 'negative_subtraction_observed'
    };
  }
  if (u !== null && signedVal < 2.0 * u) {
    return {
      incrementalEnergyJ: signedVal,
      incrementalEnergyUncertaintyJ: u,
      incrementalBelowNoiseFloor: true,
      incrementalSignalStatus: 'below_noise_floor'
    };
  }
  return {
    incrementalEnergyJ: signedVal,
    incrementalEnergyUncertaintyJ: u,
    incrementalBelowNoiseFloor: false,
    incrementalSignalStatus: 'above_noise_floor'
  };
}

const RAW_STATUS_SEVERITY: Record<RawQualityStatus, number> = {
  VALID: 0,
  QUALIFIED: 1,
  INCONCLUSIVE: 2,
  UNAVAILABLE: 3,
  INVALID: 4
};

/**
 * Returns the most conservative (worst-case) raw quality status across a set of runs.
 */
export function worstRawQualityStatus(statuses: Array<RawQualityStatus | undefined>): RawQualityStatus {
  const valid = statuses.filter((s): s is RawQualityStatus => Boolean(s));
  if (valid.length === 0) return 'UNAVAILABLE';
  let worst: RawQualityStatus = valid[0];
  for (const st of valid) {
    if (RAW_STATUS_SEVERITY[st] > RAW_STATUS_SEVERITY[worst]) {
      worst = st;
    }
  }
  return worst;
}

/**
 * Energy Partition eligibility predicate (MAEF v1.0.1 Section 2.1):
 * Strictly independent of qualitative answer correctness.
 */
export function isRunEnergyEligible(run: BenchmarkResult): boolean {
  const normalized = normalizeRawQualityStatus(run.rawStatus ?? run.qualityStatus);
  if (normalized !== 'VALID' && normalized !== 'QUALIFIED') {
    return false;
  }
  if (typeof run.totalJoules !== 'number' || !Number.isFinite(run.totalJoules) || run.totalJoules < 0) {
    return false;
  }
  return true;
}

export interface HomogeneousEnergyAggregation {
  isHomogeneous: boolean;
  energyMethod: string | null;
  domain: EnergyDomain | null;
  totalGrossJ: number | null;
  totalIncrementalJ: number | null;
  totalIncrementalUncertaintyJ: number | null;
  coverageCount: number;
  eligibleCount: number;
  reason: string | null;
}

/**
 * Aggregates gross and signed incremental energy across runs ONLY when all runs share
 * a single homogeneous (energyMethod, domain) identity and complete energy-eligible finite values
 * (parity with Python `casualwatt.evaluation.records.summarize_evaluations`).
 */
export function aggregateHomogeneousRunEnergy(runs: BenchmarkResult[]): HomogeneousEnergyAggregation {
  const eligibleCount = runs.length;
  if (eligibleCount === 0) {
    return {
      isHomogeneous: false,
      energyMethod: null,
      domain: null,
      totalGrossJ: null,
      totalIncrementalJ: null,
      totalIncrementalUncertaintyJ: null,
      coverageCount: 0,
      eligibleCount: 0,
      reason: 'no_energy_eligible_evaluations'
    };
  }

  const identities = new Set<string>();
  let singleMethod: string | null = null;
  let singleDomain: EnergyDomain | null = null;
  const grossVals: number[] = [];
  const incVals: number[] = [];
  const incUncSqVals: number[] = [];

  for (const r of runs) {
    if (!isRunEnergyEligible(r)) {
      continue;
    }
    const method = r.grossEnergy?.method || 'unspecified';
    const domain = r.grossEnergy?.domain || 'unknown';
    identities.add(`${method}|${domain}`);
    singleMethod = method;
    singleDomain = domain;
    grossVals.push(r.totalJoules as number);
    if (typeof r.incrementalJoules === 'number' && Number.isFinite(r.incrementalJoules)) {
      incVals.push(r.incrementalJoules);
      const u =
        r.incrementalEnergy?.standardUncertaintyJ ??
        r.incrementalEnergy?.conservativeBoundJ ??
        r.incrementalEnergy?.uncertaintyJ ??
        null;
      if (typeof u === 'number' && Number.isFinite(u) && u >= 0) {
        incUncSqVals.push(u * u);
      }
    }
  }

  if (identities.size > 1) {
    return {
      isHomogeneous: false,
      energyMethod: null,
      domain: null,
      totalGrossJ: null,
      totalIncrementalJ: null,
      totalIncrementalUncertaintyJ: null,
      coverageCount: grossVals.length,
      eligibleCount,
      reason: 'mixed_energy_method_or_domain'
    };
  }

  if (grossVals.length !== eligibleCount) {
    return {
      isHomogeneous: identities.size <= 1,
      energyMethod: singleMethod,
      domain: singleDomain,
      totalGrossJ: null,
      totalIncrementalJ: null,
      totalIncrementalUncertaintyJ: null,
      coverageCount: grossVals.length,
      eligibleCount,
      reason: 'measurement_missing_or_selected_energy_unavailable'
    };
  }

  const totalGrossJ = grossVals.reduce((a, b) => a + b, 0);
  const totalIncrementalJ =
    incVals.length === eligibleCount ? incVals.reduce((a, b) => a + b, 0) : null;
  const totalIncrementalUncertaintyJ =
    totalIncrementalJ !== null && incUncSqVals.length === eligibleCount
      ? Number(Math.sqrt(incUncSqVals.reduce((a, b) => a + b, 0)).toFixed(4))
      : null;

  return {
    isHomogeneous: true,
    energyMethod: singleMethod,
    domain: singleDomain,
    totalGrossJ,
    totalIncrementalJ,
    totalIncrementalUncertaintyJ,
    coverageCount: grossVals.length,
    eligibleCount,
    reason: null
  };
}

/**
 * Computes energy per output token restricted strictly to the set C of correct responses:
 *   E_tok_out_corr = sum_{i in C} E_gross_i / sum_{i in C} N_output_i
 * Returns null if C is empty, any correct run lacks a valid finite energy measurement,
 * correct runs span heterogeneous energy methods/domains, or total output tokens <= 0.
 */
export function computeBatchEnergyPerCorrectOutputToken(correctRuns: BenchmarkResult[]): number | null {
  if (correctRuns.length === 0) return null;
  const agg = aggregateHomogeneousRunEnergy(correctRuns);
  if (agg.totalGrossJ === null) return null;
  const correctOutputTokens = correctRuns.reduce(
    (sum, r) => sum + (Number.isFinite(r.completionTokens) && r.completionTokens > 0 ? r.completionTokens : 0),
    0
  );
  if (correctOutputTokens <= 0) return null;
  return Number((agg.totalGrossJ / correctOutputTokens).toFixed(4));
}

function resolveActiveEvaluation(run: BenchmarkResult): {
  layer: MaefEvaluationLayer;
  verdict: MaefCorrectnessVerdict;
  partialScore: number | null;
} {
  const ev = run.evaluation;
  if (!ev) {
    return { layer: 'none', verdict: 'unverified', partialScore: null };
  }
  if (ev.humanAdjudication && ev.humanAdjudication.adjudicationComplete) {
    const v = ev.humanAdjudication.adjudicatedVerdict;
    const ps =
      ev.humanAdjudication.adjudicatedPartialScore !== undefined
        ? ev.humanAdjudication.adjudicatedPartialScore
        : v === 'correct'
          ? 1.0
          : v === 'incorrect'
            ? 0.0
            : null;
    return { layer: 'L4_human_adjudicated', verdict: v, partialScore: ps };
  }
  const v = ev.correctnessVerdict;
  const isConclusive = v === 'correct' || v === 'incorrect' || v === 'partially_correct';
  const layer: MaefEvaluationLayer =
    ev.activeEvaluationLayer ?? (isConclusive ? 'L2_deterministic' : 'none');
  const ps =
    ev.partialScore !== undefined
      ? ev.partialScore
      : v === 'correct'
        ? 1.0
        : v === 'incorrect'
          ? 0.0
          : null;
  return { layer, verdict: v, partialScore: ps };
}

/**
 * MAEF v1.0.1 L5 Aggregator:
 * - Strictly separates Quality Partition (accuracy/compliance) from Energy Partition (rawStatus/energy validity).
 * - Never excludes a response from accuracy solely because rawStatus === 'INVALID'.
 * - Never counts L3 semantic results inside verifiedAccuracy (strictly L2 + adjudicated L4, anti-double-count).
 * - Publishes deterministicAccuracy, humanAdjudicatedAccuracy, verifiedAccuracy, and semanticAccuracy separately.
 * - Guards zero denominators with null (never [0, 0] or NaN).
 * - Enforces fail-closed energy completeness (ratio == 1.0) on ECPC_gross and preserves sign on incremental energy.
 */
export function buildIsolatedJudgeEnergyEstimand(params: {
  enabled: boolean;
  joules: number | null | undefined;
  kind?: 'measured' | 'modelled' | 'derived';
  domain?: EnergyDomain;
  method?: string;
  status?: QualityStatus;
  provenanceSummary?: string;
}): TypedEnergyEstimand | null {
  if (!params.enabled) return null;
  if (typeof params.joules !== 'number' || !Number.isFinite(params.joules) || params.joules < 0) {
    return null;
  }
  return {
    kind: params.kind ?? 'measured',
    domain: params.domain ?? 'host_emi',
    method: params.method ?? 'isolated_judge_phase_measurement',
    joules: Number(params.joules.toFixed(6)),
    uncertaintyJ: null,
    status: params.status ?? 'QUALIFIED',
    provenanceSummary:
      params.provenanceSummary ??
      'Isolated L3 Semantic Judge energy (strictly excluded from candidate ECPC)'
  };
}

export function computeMaefBatchSummary(
  runs: BenchmarkResult[],
  options?: {
    operationalFailures?: number;
    aggregationProtocol?: string;
    includeJudgeEnergyInSystemTotal?: boolean;
  }
): MaefBatchSummary {
  const extraOpFailures = Math.max(0, Math.floor(options?.operationalFailures ?? 0));
  const aggregationProtocol = options?.aggregationProtocol ?? 'unweighted_union_l4_precedence';
  const includeJudgeInSystem = Boolean(options?.includeJudgeEnergyInSystemTotal);

  let nOperationalFailures = extraOpFailures;
  let nExecutedAttempts = 0;
  let nNotApplicable = 0;
  let nQualityConclusiveL2 = 0;
  let nQualityConclusiveL4 = 0;
  let nQualityConclusiveL3 = 0;
  let nQualityNonConclusive = 0;
  let nCorrectL2 = 0;
  let nCorrectL4 = 0;
  let nCorrectL3 = 0;
  let nPartiallyCorrectL2 = 0;
  let nPartiallyCorrectL4 = 0;
  let nPartiallyCorrectL3 = 0;
  let nCompliant = 0;
  let nComplianceApplicable = 0;
  let passedConstraintsTotal = 0;
  let totalConstraintsTotal = 0;
  let partialScoreSumVerified = 0;
  let partialScoreCountVerified = 0;
  let partialScoreSumSemantic = 0;
  let partialScoreCountSemantic = 0;

  let nEnergyEligible = 0;
  let nJointVerifiedAndEnergyEligible = 0;
  const energyEligibleRuns: BenchmarkResult[] = [];
  const verifiedCorrectRuns: BenchmarkResult[] = [];

  for (const run of runs) {
    const energyEligible = isRunEnergyEligible(run);
    if (energyEligible) {
      nEnergyEligible++;
      energyEligibleRuns.push(run);
    }

    if (run.evaluation?.executionStatus === 'operational_failure') {
      nOperationalFailures++;
      continue;
    }

    nExecutedAttempts++;

    const compStatus = run.evaluation?.complianceStatus;
    if (compStatus === 'pass' || compStatus === 'fail') {
      nComplianceApplicable++;
      if (compStatus === 'pass') nCompliant++;
    }
    const compDetails = run.evaluation?.complianceDetails;
    if (compDetails && compDetails.totalConstraints > 0) {
      passedConstraintsTotal += compDetails.passedConstraints;
      totalConstraintsTotal += compDetails.totalConstraints;
    }

    const active = resolveActiveEvaluation(run);
    if (active.verdict === 'not_applicable') {
      nNotApplicable++;
      continue;
    }

    const isConclusive =
      active.verdict === 'correct' ||
      active.verdict === 'incorrect' ||
      active.verdict === 'partially_correct';

    if (!isConclusive || active.layer === 'none') {
      nQualityNonConclusive++;
      continue;
    }

    if (active.layer === 'L2_deterministic') {
      nQualityConclusiveL2++;
      if (active.verdict === 'correct') {
        nCorrectL2++;
        verifiedCorrectRuns.push(run);
      } else if (active.verdict === 'partially_correct') {
        nPartiallyCorrectL2++;
      }
      if (typeof active.partialScore === 'number' && Number.isFinite(active.partialScore)) {
        partialScoreSumVerified += active.partialScore;
        partialScoreCountVerified++;
      }
      if (energyEligible) nJointVerifiedAndEnergyEligible++;
    } else if (active.layer === 'L4_human_adjudicated') {
      nQualityConclusiveL4++;
      if (active.verdict === 'correct') {
        nCorrectL4++;
        verifiedCorrectRuns.push(run);
      } else if (active.verdict === 'partially_correct') {
        nPartiallyCorrectL4++;
      }
      if (typeof active.partialScore === 'number' && Number.isFinite(active.partialScore)) {
        partialScoreSumVerified += active.partialScore;
        partialScoreCountVerified++;
      }
      if (energyEligible) nJointVerifiedAndEnergyEligible++;
    } else if (active.layer === 'L3_semantic_judge') {
      nQualityConclusiveL3++;
      if (active.verdict === 'correct') {
        nCorrectL3++;
      } else if (active.verdict === 'partially_correct') {
        nPartiallyCorrectL3++;
      }
      if (typeof active.partialScore === 'number' && Number.isFinite(active.partialScore)) {
        partialScoreSumSemantic += active.partialScore;
        partialScoreCountSemantic++;
      }
    }
  }

  const nTotalAttempts = nExecutedAttempts + nOperationalFailures;
  const nEvaluableAll = Math.max(0, nTotalAttempts - nNotApplicable);
  const nEvaluableExecuted = Math.max(0, nExecutedAttempts - nNotApplicable);
  const nConclusiveVerified = nQualityConclusiveL2 + nQualityConclusiveL4;
  const nCorrectVerified = nCorrectL2 + nCorrectL4;

  const deterministicAccuracyCI = computeProportionCI(nCorrectL2, nQualityConclusiveL2);
  const humanAdjudicatedAccuracyCI = computeProportionCI(nCorrectL4, nQualityConclusiveL4);
  const verifiedAccuracyCI = computeProportionCI(nCorrectVerified, nConclusiveVerified);
  const semanticAccuracyCI = computeProportionCI(nCorrectL3, nQualityConclusiveL3);
  const allAttemptSuccessRateCI = computeProportionCI(nCorrectVerified, nEvaluableAll);
  const executedAttemptSuccessRateCI = computeProportionCI(nCorrectVerified, nEvaluableExecuted);

  const nEnergyIneligible = Math.max(0, nTotalAttempts - nEnergyEligible);
  const energyCompletenessRatio =
    nTotalAttempts > 0 ? Number((nEnergyEligible / nTotalAttempts).toFixed(4)) : null;

  // Fail-closed ECPC requires 100% energy completeness across all attempts + homogeneous domain/method
  const fullEnergyAgg =
    extraOpFailures === 0
      ? aggregateHomogeneousRunEnergy(runs)
      : {
          isHomogeneous: false,
          energyMethod: null,
          domain: null,
          totalGrossJ: null,
          totalIncrementalJ: null,
          totalIncrementalUncertaintyJ: null,
          coverageCount: nEnergyEligible,
          eligibleCount: nTotalAttempts,
          reason: 'operational_failures_present_incomplete_energy'
        };

  // Mean energy per measured attempt over homogeneous energy-eligible subset (transparently reports coverage)
  const eligibleEnergyAgg = aggregateHomogeneousRunEnergy(energyEligibleRuns);
  const meanEnergyPerAttemptJ =
    eligibleEnergyAgg.totalGrossJ !== null && energyEligibleRuns.length > 0
      ? Number((eligibleEnergyAgg.totalGrossJ / energyEligibleRuns.length).toFixed(3))
      : null;

  const ecpcGrossJ =
    energyCompletenessRatio === 1.0 && fullEnergyAgg.totalGrossJ !== null && nCorrectVerified > 0
      ? Number((fullEnergyAgg.totalGrossJ / nCorrectVerified).toFixed(3))
      : null;

  const ecpcIncrementalJ =
    energyCompletenessRatio === 1.0 && fullEnergyAgg.totalIncrementalJ !== null && nCorrectVerified > 0
      ? Number((fullEnergyAgg.totalIncrementalJ / nCorrectVerified).toFixed(3))
      : null;

  // Always-visible Dual-ECPC over homogeneous physical readings (retaining unstable/partial values with explicit warnings)
  const verifiedCorrectSet = new Set(verifiedCorrectRuns);
  const grossPhysicalRuns = runs.filter(
    r => typeof r.totalJoules === 'number' && Number.isFinite(r.totalJoules) && r.totalJoules >= 0
  );
  const incPhysicalRuns = runs.filter(
    r => typeof r.incrementalJoules === 'number' && Number.isFinite(r.incrementalJoules)
  );
  const isRunUnstableForDisplay = (r: BenchmarkResult): boolean => {
    const norm = normalizeRawQualityStatus(r.rawStatus ?? r.qualityStatus);
    if (norm === 'INVALID' || norm === 'UNAVAILABLE' || norm === 'INCONCLUSIVE') return true;
    if (r.baselineEvidence && r.baselineEvidence.isStable === false) return true;
    return false;
  };
  const grossPhysIdentities = new Set(
    grossPhysicalRuns.map(r => `${r.grossEnergy?.method || 'unspecified'}|${r.grossEnergy?.domain || 'unknown'}`)
  );
  const incPhysIdentities = new Set(
    incPhysicalRuns.map(r => `${r.grossEnergy?.method || 'unspecified'}|${r.grossEnergy?.domain || 'unknown'}`)
  );

  let ecpcGrossAvailableJ: number | null = null;
  let unstableGrossRunCount = 0;
  if (grossPhysicalRuns.length > 0 && grossPhysIdentities.size === 1) {
    const corrInGross = grossPhysicalRuns.filter(r => verifiedCorrectSet.has(r)).length;
    unstableGrossRunCount = grossPhysicalRuns.filter(isRunUnstableForDisplay).length;
    if (corrInGross > 0) {
      const sumGrossPhys = grossPhysicalRuns.reduce((acc, r) => acc + (r.totalJoules as number), 0);
      ecpcGrossAvailableJ = Number((sumGrossPhys / corrInGross).toFixed(3));
    }
  }

  let ecpcIncrementalAvailableJ: number | null = null;
  let ecpcIncrementalCoverageRatio: number | null =
    nTotalAttempts > 0 ? Number((incPhysicalRuns.length / nTotalAttempts).toFixed(4)) : null;
  let ecpcIncrementalAvailabilityStatus: MaefBatchSummary['ecpcIncrementalAvailabilityStatus'] = 'UNAVAILABLE';
  let ecpcInstabilityWarning: string | null = null;
  const unstableIncrementalRunCount = incPhysicalRuns.filter(isRunUnstableForDisplay).length;

  if (incPhysIdentities.size > 1) {
    ecpcIncrementalAvailabilityStatus = 'MIXED_DOMAIN';
    ecpcIncrementalCoverageRatio = null;
  } else if (incPhysicalRuns.length === 0 || nTotalAttempts === 0) {
    ecpcIncrementalAvailabilityStatus = 'UNAVAILABLE';
  } else {
    const corrInInc = incPhysicalRuns.filter(r => verifiedCorrectSet.has(r)).length;
    if (corrInInc === 0) {
      ecpcIncrementalAvailabilityStatus = 'NO_CORRECT_RESPONSES';
    } else {
      const sumIncPhys = incPhysicalRuns.reduce((acc, r) => acc + (r.incrementalJoules as number), 0);
      ecpcIncrementalAvailableJ = Number((sumIncPhys / corrInInc).toFixed(3));
      const covRatio = incPhysicalRuns.length / nTotalAttempts;
      const covPct = Number((covRatio * 100).toFixed(1));
      if (unstableIncrementalRunCount > 0) {
        ecpcIncrementalAvailabilityStatus = 'UNSTABLE_BASELINE_INCLUDED';
        ecpcInstabilityWarning =
          `INSTABILE: include ${unstableIncrementalRunCount}/${incPhysicalRuns.length} prove con baseline instabile/deriva` +
          (incPhysicalRuns.length < nTotalAttempts ? ` (copertura ${covPct}%)` : '');
      } else if (covRatio < 0.8) {
        ecpcIncrementalAvailabilityStatus = 'UNSTABLE_LOW_COVERAGE';
        ecpcInstabilityWarning = `INSTABILE: copertura netta parziale ${covPct}% (< 80%); valore mostrato a fini esplorativi`;
      } else if (incPhysicalRuns.length < nTotalAttempts) {
        ecpcIncrementalAvailabilityStatus = 'QUALIFIED_PARTIAL';
        ecpcInstabilityWarning = `PARZIALE: copertura netta ${covPct}% (${incPhysicalRuns.length}/${nTotalAttempts} prove)`;
      } else {
        ecpcIncrementalAvailabilityStatus = 'COMPLETE';
      }
    }
  }

  if (
    ecpcInstabilityWarning === null &&
    ecpcGrossAvailableJ !== null &&
    ecpcGrossJ === null
  ) {
    if (unstableGrossRunCount > 0) {
      ecpcInstabilityWarning = `INSTABILE: include ${unstableGrossRunCount}/${grossPhysicalRuns.length} prove non valide/instabili`;
    } else if (grossPhysicalRuns.length < nTotalAttempts) {
      const grossCovPct = Number(((grossPhysicalRuns.length / nTotalAttempts) * 100).toFixed(1));
      ecpcInstabilityWarning = `PARZIALE: copertura lorda ${grossCovPct}% (${grossPhysicalRuns.length}/${nTotalAttempts} prove)`;
    }
  }

  // Separate complementary diagnostic metric: mean energy of verified-correct responses only (never substituted for ECPC)
  const corrGrossVals = verifiedCorrectRuns
    .filter(r => typeof r.totalJoules === 'number' && Number.isFinite(r.totalJoules) && r.totalJoules >= 0)
    .map(r => r.totalJoules as number);
  const corrIncVals = verifiedCorrectRuns
    .filter(r => typeof r.incrementalJoules === 'number' && Number.isFinite(r.incrementalJoules))
    .map(r => r.incrementalJoules as number);
  const meanEnergyCorrectOnlyGrossJ =
    grossPhysIdentities.size <= 1 && corrGrossVals.length > 0
      ? Number((corrGrossVals.reduce((a, b) => a + b, 0) / corrGrossVals.length).toFixed(3))
      : null;
  const meanEnergyCorrectOnlyIncrementalJ =
    incPhysIdentities.size <= 1 && corrIncVals.length > 0
      ? Number((corrIncVals.reduce((a, b) => a + b, 0) / corrIncVals.length).toFixed(3))
      : null;

  const energyPerOutputTokenCorrectResponsesJ =
    computeBatchEnergyPerCorrectOutputToken(verifiedCorrectRuns);

  let energyPerOutputTokenCorrectResponsesAvailableJ: number | null = energyPerOutputTokenCorrectResponsesJ;
  if (energyPerOutputTokenCorrectResponsesAvailableJ === null) {
    if (grossPhysicalRuns.length > 0 && grossPhysIdentities.size === 1) {
      const corrPhys = grossPhysicalRuns.filter(r => verifiedCorrectSet.has(r));
      const corrTok = corrPhys.reduce(
        (sum, r) => sum + (Number.isFinite(r.completionTokens) && r.completionTokens > 0 ? r.completionTokens : 0),
        0
      );
      if (corrPhys.length > 0 && corrTok > 0) {
        const corrGross = corrPhys.reduce((sum, r) => sum + (r.totalJoules as number), 0);
        energyPerOutputTokenCorrectResponsesAvailableJ = Number((corrGross / corrTok).toFixed(4));
      }
    } else if (incPhysicalRuns.length > 0 && incPhysIdentities.size === 1) {
      const corrInc = incPhysicalRuns.filter(
        r => verifiedCorrectSet.has(r) && typeof r.incrementalJoules === 'number' && r.incrementalJoules >= 0
      );
      const corrTok = corrInc.reduce(
        (sum, r) => sum + (Number.isFinite(r.completionTokens) && r.completionTokens > 0 ? r.completionTokens : 0),
        0
      );
      if (corrInc.length > 0 && corrTok > 0) {
        const corrNet = corrInc.reduce((sum, r) => sum + (r.incrementalJoules as number), 0);
        energyPerOutputTokenCorrectResponsesAvailableJ = Number((corrNet / corrTok).toFixed(4));
      }
    }
  }

  const incSignal = classifyIncrementalEnergySignal({
    grossEnergyJ: fullEnergyAgg.totalGrossJ,
    incrementalEnergyJ: fullEnergyAgg.totalIncrementalJ,
    incrementalUncertaintyJ: fullEnergyAgg.totalIncrementalUncertaintyJ
  });
  const resolvedEnergyReason =
    eligibleEnergyAgg.reason === 'mixed_energy_method_or_domain'
      ? 'mixed_energy_method_or_domain'
      : fullEnergyAgg.reason;

  // Step 4: Strictly isolated Judge energy accounting (never alters candidate totals or ECPC)
  const judgeEnergyVals: number[] = [];
  const judgeIdentities = new Set<string>();
  let judgeEnergyMethod: string | null = null;
  let judgeEnergyDomain: EnergyDomain | null = null;
  for (const run of runs) {
    const rawJ =
      typeof run.judgeEnergy?.joules === 'number' && Number.isFinite(run.judgeEnergy.joules)
        ? run.judgeEnergy.joules
        : typeof run.evaluation?.judgeEnergyJ === 'number' && Number.isFinite(run.evaluation.judgeEnergyJ)
          ? run.evaluation.judgeEnergyJ
          : null;
    if (rawJ !== null && rawJ >= 0) {
      judgeEnergyVals.push(rawJ);
      const jm = run.judgeEnergy?.method ?? null;
      const jd = run.judgeEnergy?.domain ?? null;
      judgeIdentities.add(`${jm ?? ''}|${jd ?? ''}`);
      judgeEnergyMethod = jm;
      judgeEnergyDomain = jd;
    }
  }
  const nJudgeEnergyMeasured = judgeEnergyVals.length;
  const judgeHomogeneous = judgeIdentities.size === 1;
  if (!judgeHomogeneous) {
    judgeEnergyMethod = null;
    judgeEnergyDomain = null;
  }
  const totalIsolatedJudgeEnergyJ =
    nJudgeEnergyMeasured > 0 && judgeHomogeneous
      ? Number(judgeEnergyVals.reduce((a, b) => a + b, 0).toFixed(6))
      : null;
  const meanIsolatedJudgeEnergyJ =
    nJudgeEnergyMeasured > 0 && judgeHomogeneous && totalIsolatedJudgeEnergyJ !== null
      ? Number((judgeEnergyVals.reduce((a, b) => a + b, 0) / nJudgeEnergyMeasured).toFixed(6))
      : null;

  const resolvedCandMethod = fullEnergyAgg.energyMethod ?? eligibleEnergyAgg.energyMethod;
  const resolvedCandDomain = fullEnergyAgg.domain ?? eligibleEnergyAgg.domain;
  const totalGrossEnergyJ =
    fullEnergyAgg.totalGrossJ !== null ? Number(fullEnergyAgg.totalGrossJ.toFixed(3)) : null;

  let totalSystemEnergyWithJudgeJ: number | null = null;
  let systemEnergyAggregationReason: string | null = null;
  if (!includeJudgeInSystem) {
    systemEnergyAggregationReason = 'opt_in_disabled';
  } else if (nJudgeEnergyMeasured === 0) {
    systemEnergyAggregationReason = 'judge_energy_unavailable';
  } else if (!judgeHomogeneous) {
    systemEnergyAggregationReason = 'mixed_judge_energy_method_or_domain';
  } else if (totalGrossEnergyJ === null) {
    systemEnergyAggregationReason = 'candidate_energy_incomplete';
  } else if (
    judgeEnergyMethod === null ||
    judgeEnergyDomain === null ||
    resolvedCandMethod === null ||
    resolvedCandDomain === null ||
    judgeEnergyMethod !== resolvedCandMethod ||
    judgeEnergyDomain !== resolvedCandDomain
  ) {
    systemEnergyAggregationReason = 'heterogeneous_candidate_vs_judge_energy_domain_or_method';
  } else if (totalIsolatedJudgeEnergyJ !== null) {
    totalSystemEnergyWithJudgeJ = Number((totalGrossEnergyJ + totalIsolatedJudgeEnergyJ).toFixed(3));
    systemEnergyAggregationReason = null;
  }

  return {
    schemaVersion: 'casualwatt.maef-summary/1.0',
    nTotalAttempts,
    nOperationalFailures,
    nExecutedAttempts,
    nNotApplicable,
    nEvaluableAll,
    nEvaluableExecuted,
    nQualityConclusiveL2,
    nQualityConclusiveL4,
    nQualityConclusiveL3,
    nQualityNonConclusive,
    nCorrectL2,
    nCorrectL4,
    nCorrectL3,
    nPartiallyCorrectL2,
    nPartiallyCorrectL4,
    nPartiallyCorrectL3,
    nCompliant,
    nComplianceApplicable,
    passedConstraintsTotal,
    totalConstraintsTotal,
    nEnergyEligible,
    nEnergyIneligible,
    nJointVerifiedAndEnergyEligible,
    energyCompletenessRatio,
    nMissingEnergyAttempts: nEnergyIneligible,
    deterministicAccuracy: deterministicAccuracyCI ? deterministicAccuracyCI.estimate : null,
    deterministicAccuracyCI,
    humanAdjudicatedAccuracy: humanAdjudicatedAccuracyCI ? humanAdjudicatedAccuracyCI.estimate : null,
    humanAdjudicatedAccuracyCI,
    verifiedAccuracy: verifiedAccuracyCI ? verifiedAccuracyCI.estimate : null,
    verifiedAccuracyCI,
    verifiedAccuracyAggregationProtocol: aggregationProtocol,
    verifiedAccuracyIneligibilityReason:
      nConclusiveVerified === 0 ? 'no_conclusive_l2_or_l4_evaluations' : null,
    semanticAccuracy: semanticAccuracyCI ? semanticAccuracyCI.estimate : null,
    semanticAccuracyCI,
    partialCorrectnessMeanVerified:
      partialScoreCountVerified > 0
        ? Number((partialScoreSumVerified / partialScoreCountVerified).toFixed(4))
        : null,
    partialCorrectnessMeanSemantic:
      partialScoreCountSemantic > 0
        ? Number((partialScoreSumSemantic / partialScoreCountSemantic).toFixed(4))
        : null,
    operationalFailureRate:
      nTotalAttempts > 0 ? Number((nOperationalFailures / nTotalAttempts).toFixed(4)) : null,
    allAttemptSuccessRate: allAttemptSuccessRateCI ? allAttemptSuccessRateCI.estimate : null,
    allAttemptSuccessRateCI,
    executedAttemptSuccessRate: executedAttemptSuccessRateCI ? executedAttemptSuccessRateCI.estimate : null,
    executedAttemptSuccessRateCI,
    scoringCoverageVerified:
      nEvaluableExecuted > 0 ? Number((nConclusiveVerified / nEvaluableExecuted).toFixed(4)) : null,
    scoringCoverageVerifiedAll:
      nEvaluableAll > 0 ? Number((nConclusiveVerified / nEvaluableAll).toFixed(4)) : null,
    scoringCoverageWithSemantic:
      nEvaluableExecuted > 0
        ? Number(((nConclusiveVerified + nQualityConclusiveL3) / nEvaluableExecuted).toFixed(4))
        : null,
    structuralComplianceRate:
      nComplianceApplicable > 0 ? Number((nCompliant / nComplianceApplicable).toFixed(4)) : null,
    constraintPassRate:
      totalConstraintsTotal > 0 ? Number((passedConstraintsTotal / totalConstraintsTotal).toFixed(4)) : null,
    energyMethod: resolvedCandMethod,
    energyDomain: resolvedCandDomain,
    energyAggregationReason: resolvedEnergyReason,
    totalGrossEnergyJ,
    totalIncrementalEnergyJ:
      fullEnergyAgg.totalIncrementalJ !== null ? Number(fullEnergyAgg.totalIncrementalJ.toFixed(3)) : null,
    totalIncrementalUncertaintyJ: fullEnergyAgg.totalIncrementalUncertaintyJ,
    incrementalBelowNoiseFloor: incSignal.incrementalBelowNoiseFloor,
    incrementalSignalStatus: incSignal.incrementalSignalStatus,
    meanEnergyPerAttemptJ,
    ecpcGrossJ,
    ecpcIncrementalJ,
    ecpcGrossAvailableJ,
    ecpcIncrementalAvailableJ,
    ecpcIncrementalCoverageRatio,
    ecpcIncrementalAvailabilityStatus,
    ecpcInstabilityWarning,
    unstableIncrementalRunCount,
    meanEnergyCorrectOnlyGrossJ,
    meanEnergyCorrectOnlyIncrementalJ,
    energyPerOutputTokenCorrectResponsesJ,
    energyPerOutputTokenCorrectResponsesAvailableJ,
    nJudgeEnergyMeasured,
    totalIsolatedJudgeEnergyJ,
    meanIsolatedJudgeEnergyJ,
    judgeEnergyMethod,
    judgeEnergyDomain,
    judgeEnergyIsolatedFromCandidate: true,
    includeJudgeEnergyInSystemTotal: includeJudgeInSystem,
    totalSystemEnergyWithJudgeJ,
    systemEnergyAggregationReason
  };
}

const VERIFIED_PARETO_LAYERS = new Set<MaefParetoEvaluationLayer>([
  'L2_deterministic',
  'L4_human_adjudicated',
  'verified_L2_L4'
]);

function resolveParetoLayerMetadata(c: Omit<ParetoCandidateMetric, 'isOnFrontier'>): {
  evaluationLayer: MaefParetoEvaluationLayer;
  judgeCalibrationStatus: MaefJudgeCalibrationStatus | null;
  isVerifiedPrimaryFrontier: boolean;
} {
  const evaluationLayer: MaefParetoEvaluationLayer = c.evaluationLayer ?? 'L2_deterministic';
  if (evaluationLayer === 'L3_semantic_judge') {
    const judgeCalibrationStatus: MaefJudgeCalibrationStatus =
      c.judgeCalibrationStatus ?? 'uncalibrated';
    return {
      evaluationLayer,
      judgeCalibrationStatus,
      isVerifiedPrimaryFrontier: false
    };
  }
  return {
    evaluationLayer,
    judgeCalibrationStatus: null,
    isVerifiedPrimaryFrontier: VERIFIED_PARETO_LAYERS.has(evaluationLayer)
  };
}

function buildParetoContextKey(c: Omit<ParetoCandidateMetric, 'isOnFrontier'>): string {
  const meta = resolveParetoLayerMetadata(c);
  return [
    c.datasetId || 'unspecified',
    c.datasetRevision || 'unspecified',
    c.split || 'unspecified',
    c.scorerId || 'unspecified',
    c.scorerVersion || 'unspecified',
    c.energyMethod || 'unspecified',
    c.domain,
    c.executionTarget || 'unspecified',
    meta.evaluationLayer,
    meta.judgeCalibrationStatus || 'n/a'
  ].join('|');
}

export interface ParetoPartitionGroup {
  partitionKey: string;
  datasetId: string;
  datasetRevision: string;
  split: string;
  scorerId: string;
  scorerVersion: string;
  energyMethod: string;
  domain: EnergyDomain;
  executionTarget: string;
  evaluationLayer: MaefParetoEvaluationLayer;
  judgeCalibrationStatus: MaefJudgeCalibrationStatus | null;
  isVerifiedPrimaryFrontier: boolean;
  candidates: ParetoCandidateMetric[];
}

export interface ParetoFrontierOptions {
  minimumCoverage?: number;
  allowUncalibratedSemanticFrontier?: boolean;
}

export function computeParetoFrontier(
  candidates: Omit<ParetoCandidateMetric, 'isOnFrontier'>[],
  options?: ParetoFrontierOptions
): ParetoCandidateMetric[] {
  if (candidates.length === 0) return [];
  const contextKeys = new Set(candidates.map(buildParetoContextKey));
  if (contextKeys.size > 1) {
    throw new Error(
      'Pareto candidates require a homogeneous dataset, scorer, energyMethod/domain, executionTarget, and evaluationLayer'
    );
  }

  const allowUncalibrated = Boolean(options?.allowUncalibratedSemanticFrontier);
  const minCoverage = options?.minimumCoverage;

  const evaluated: ParetoCandidateMetric[] = candidates.map(c => {
    const key = buildParetoContextKey(c);
    const meta = resolveParetoLayerMetadata(c);

    if (
      meta.evaluationLayer === 'L3_semantic_judge' &&
      meta.judgeCalibrationStatus !== 'calibrated' &&
      !allowUncalibrated
    ) {
      return {
        ...c,
        evaluationLayer: meta.evaluationLayer,
        judgeCalibrationStatus: meta.judgeCalibrationStatus,
        isVerifiedPrimaryFrontier: false,
        paretoPartitionKey: key,
        paretoExclusionReason: 'uncalibrated_semantic_judge_blocked',
        isOnFrontier: false
      };
    }

    if (
      typeof minCoverage === 'number' &&
      Number.isFinite(minCoverage) &&
      (c.coverage === null || c.coverage < minCoverage)
    ) {
      return {
        ...c,
        evaluationLayer: meta.evaluationLayer,
        judgeCalibrationStatus: meta.judgeCalibrationStatus,
        isVerifiedPrimaryFrontier: meta.isVerifiedPrimaryFrontier,
        paretoPartitionKey: key,
        paretoExclusionReason: 'below_minimum_coverage',
        isOnFrontier: false
      };
    }

    if (c.accuracyScored === null || c.accuracyScored <= 0 || c.energyPerCorrectJ === null) {
      return {
        ...c,
        evaluationLayer: meta.evaluationLayer,
        judgeCalibrationStatus: meta.judgeCalibrationStatus,
        isVerifiedPrimaryFrontier: meta.isVerifiedPrimaryFrontier,
        paretoPartitionKey: key,
        paretoExclusionReason: c.accuracyScored === null ? 'not_scored' : 'missing_energy_or_zero_accuracy',
        energyPerCorrectJ: null,
        isOnFrontier: false
      };
    }
    return {
      ...c,
      evaluationLayer: meta.evaluationLayer,
      judgeCalibrationStatus: meta.judgeCalibrationStatus,
      isVerifiedPrimaryFrontier: meta.isVerifiedPrimaryFrontier,
      paretoPartitionKey: key,
      paretoExclusionReason: null,
      isOnFrontier: false
    };
  });

  return evaluated.map(cand => {
    const candEnergy = cand.energyPerCorrectJ;
    if (
      cand.paretoExclusionReason !== null ||
      candEnergy === null ||
      cand.accuracyScored === null ||
      cand.accuracyScored <= 0
    ) {
      return cand;
    }

    const candCov = cand.coverage ?? 0;
    const isDominated = evaluated.some(other => {
      if (
        other.id === cand.id ||
        other.paretoExclusionReason !== null ||
        other.energyPerCorrectJ === null ||
        other.accuracyScored === null
      ) {
        return false;
      }
      const otherCov = other.coverage ?? 0;
      const atLeastAsGood =
        other.accuracyScored >= cand.accuracyScored! &&
        otherCov >= candCov &&
        other.energyPerCorrectJ <= candEnergy;
      const strictlyBetter =
        other.accuracyScored > cand.accuracyScored! ||
        otherCov > candCov ||
        other.energyPerCorrectJ < candEnergy;
      return atLeastAsGood && strictlyBetter;
    });

    return { ...cand, isOnFrontier: !isDominated };
  });
}

export function computePartitionedParetoFrontiers(
  candidates: Omit<ParetoCandidateMetric, 'isOnFrontier'>[],
  options?: ParetoFrontierOptions
): ParetoPartitionGroup[] {
  const groups = new Map<string, Omit<ParetoCandidateMetric, 'isOnFrontier'>[]>();
  for (const c of candidates) {
    const key = buildParetoContextKey(c);
    const list = groups.get(key) || [];
    list.push(c);
    groups.set(key, list);
  }

  const result: ParetoPartitionGroup[] = [];
  for (const [partitionKey, group] of groups.entries()) {
    const first = group[0];
    const meta = resolveParetoLayerMetadata(first);
    result.push({
      partitionKey,
      datasetId: first.datasetId || 'unspecified',
      datasetRevision: first.datasetRevision || 'unspecified',
      split: first.split || 'unspecified',
      scorerId: first.scorerId || 'unspecified',
      scorerVersion: first.scorerVersion || 'unspecified',
      energyMethod: first.energyMethod || 'unspecified',
      domain: first.domain,
      executionTarget: first.executionTarget || 'unspecified',
      evaluationLayer: meta.evaluationLayer,
      judgeCalibrationStatus: meta.judgeCalibrationStatus,
      isVerifiedPrimaryFrontier: meta.isVerifiedPrimaryFrontier,
      candidates: computeParetoFrontier(group, options)
    });
  }
  return result;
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
 * Generates canonical CSV aligned with Python CasualWatt export contract (`raw_status` + `quality_verdict`).
 */
export function exportCanonicalRunsToCsv(runs: BenchmarkResult[]): string {
  const headers = [
    'algorithm_version',
    'baseline_protocol_version',
    'validator_version',
    'ground_truth_source',
    'energy_calculation_method',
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
    'gate_preset',
    'gate_max_cv_pct',
    'gate_max_drift_pct',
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
    'edp_j_s',
    'ed2p_j_s2',
    'cloud_c5_modelled_j',
    'network_energy_j',
    'isolated_judge_energy_j',
    'compliance_status',
    'correctness_verdict',
    'lexical_overlap_score',
    'lexical_overlap_method',
    'is_correct',
    'ecpc_gross_j',
    'ecpc_incremental_j',
    'energy_per_output_token_correct_responses_j',
    'cost',
    'co2_grams',
    'joules_per_total_token',
    'joules_per_output_token',
    'gross_uncertainty_semantics',
    'gross_uncertainty_qualified_for_gum',
    'incremental_standard_uncertainty_j',
    'incremental_conservative_bound_j',
    'partial_baseline_conservative_bound_j',
    'cold_load_energy_j',
    'warm_up_energy_j',
    'prefill_energy_j',
    'decode_energy_j',
    'teardown_energy_j',
    'prefill_j_per_input_token',
    'decode_j_per_output_token',
    'lifecycle_overhead_j',
    'marginal_inference_energy_j',
    'phase_conservation_verified',
    'phase_conservation_residual_j',
    ...NETWORK_CSV_TAIL_COLUMNS
  ];

  const rows = runs.map((r) => {
    const rAny = r as unknown as Record<string, unknown>;
    const isFailedBeforeInf = rAny._executionStatus === 'FAILED_BEFORE_INFERENCE';
    const promptTokCsv =
      isFailedBeforeInf
        ? ''
        : rAny._promptTokensNullable !== undefined
          ? (rAny._promptTokensNullable ?? '')
          : (r.promptTokens ?? '');
    const compTokCsv =
      isFailedBeforeInf
        ? ''
        : rAny._completionTokensNullable !== undefined
          ? (rAny._completionTokensNullable ?? '')
          : (r.completionTokens ?? '');
    const totTokCsv =
      isFailedBeforeInf
        ? ''
        : rAny._totalTokensNullable !== undefined
          ? (rAny._totalTokensNullable ?? '')
          : (r.totalTokens ?? '');
    const tpsCsv =
      isFailedBeforeInf
        ? ''
        : rAny._tps !== undefined
          ? (rAny._tps ?? '')
          : (r.tokensPerSecond ?? '');
    const compTokNum = typeof compTokCsv === 'number' ? compTokCsv : 0;
    const totTokNum = typeof totTokCsv === 'number' ? totTokCsv : 0;

    const rawStatus = r.rawStatus || r.qualityStatus || resolveEffectiveRunQualityStatus(r);
    const verdict = r.qualityBadge || mapRawStatusToUiBadge(rawStatus);
    const derived = !isFailedBeforeInf && r.evaluation
      ? computeEcpcMetrics({
          totalJoules: r.totalJoules,
          incrementalJoules: r.incrementalJoules,
          isCorrect: r.evaluation.isCorrect,
          completionTokens: compTokNum
        })
      : { ecpcJ: null, ecpcGrossJ: null, ecpcIncrementalJ: null, energyPerOutputTokenCorrectResponsesJ: null };
    const evCompat = r.evaluation as (Record<string, unknown> | undefined);
    const legacyOverlap = evCompat?.semanticSimilarityScore;
    const legacyPerTok = evCompat?.epclJPerToken;
    const jPerTotalTok =
      r.joulesPerTotalToken ??
      (typeof r.totalJoules === 'number' && totTokNum > 0 ? computeJoulesPerTotalToken(r.totalJoules, totTokNum) : null);
    const jPerOutTok =
      r.joulesPerOutputToken ??
      (typeof r.totalJoules === 'number' && compTokNum > 0 ? computeJoulesPerOutputToken(r.totalJoules, compTokNum) : null);
    return [
      ALGORITHM_VERSION,
      r.protocolRecord?.baselineProtocol || BASELINE_PROTOCOL_VERSION,
      VALIDATOR_VERSION,
      r.evaluation?.scorerId || 'unverified',
      r.grossEnergy?.method && r.grossEnergy.method !== 'unknown' ? r.grossEnergy.method : '',
      r.runId || r.id,
      r.wallTimeUtc || (typeof r.timestamp === 'number' ? new Date(r.timestamp).toISOString() : ''),
      r.executionTarget || '',
      r.cloudProvider || '',
      r.modelName,
      r.quantization || '',
      r.hardware?.name || '',
      r.sourceMode || (r.isSimulated ? 'simulator' : ''),
      r.grossEnergy?.domain && r.grossEnergy.domain !== 'unknown' ? r.grossEnergy.domain : '',
      rawStatus,
      verdict,
      r.qualityMetrics?.snr ?? '',
      r.qualityMetrics?.driftPercent ?? '',
      r.qualityMetrics?.cvPercent ?? '',
      r.qualityMetrics?.gateThresholds?.preset ?? r.protocolRecord?.qualityGate?.preset ?? '',
      r.qualityMetrics?.gateThresholds?.validMaxCvPercent ?? r.protocolRecord?.qualityGate?.validMaxCvPercent ?? '',
      r.qualityMetrics?.gateThresholds?.validMaxDriftPercent ?? r.protocolRecord?.qualityGate?.validMaxDriftPercent ?? '',
      r.qualityMetrics?.quiescenceReady ?? '',
      (r.qualityMetrics?.reasons || r.qualityNotes || []).join(' | '),
      r.protocolRecord?.baselineProtocol || '',
      promptTokCsv,
      compTokCsv,
      totTokCsv,
      !isFailedBeforeInf && typeof r.totalDurationMs === 'number' && r.totalDurationMs > 0 ? (r.totalDurationMs / 1000).toFixed(3) : '',
      tpsCsv,
      !isFailedBeforeInf ? (r.avgPowerWatts ?? '') : '',
      !isFailedBeforeInf ? (r.totalJoules ?? '') : '',
      !isFailedBeforeInf && r.incrementalJoules !== undefined && r.incrementalJoules !== null ? r.incrementalJoules : '',
      r.edpJS ?? (typeof r.totalJoules === 'number' ? computeEdpJS(r.totalJoules, r.totalDurationMs / 1000) : null) ?? '',
      r.ed2pJS2 ?? (typeof r.totalJoules === 'number' ? computeEd2pJS2(r.totalJoules, r.totalDurationMs / 1000) : null) ?? '',
      r.cloudModelledEnergy?.joules ?? '',
      r.networkEnergy?.joules ?? '',
      r.evaluation?.judgeEnergyJ ?? '',
      r.evaluation?.complianceStatus ?? '',
      r.evaluation?.correctnessVerdict ?? '',
      r.evaluation?.lexicalOverlapScore ?? legacyOverlap ?? '',
      r.evaluation?.lexicalOverlapMethod ?? (r.evaluation?.lexicalOverlapScore !== undefined ? 'token_set_overlap' : ''),
      r.evaluation?.isCorrect ?? '',
      r.evaluation?.ecpcGrossJ ?? r.evaluation?.ecpcJ ?? derived.ecpcGrossJ ?? '',
      r.evaluation?.ecpcIncrementalJ ?? derived.ecpcIncrementalJ ?? '',
      r.evaluation?.energyPerOutputTokenCorrectResponsesJ ?? legacyPerTok ?? derived.energyPerOutputTokenCorrectResponsesJ ?? '',
      typeof r.cost === 'number' ? r.cost.toFixed(6) : '',
      typeof r.co2Grams === 'number' ? r.co2Grams.toFixed(4) : '',
      jPerTotalTok ?? '',
      jPerOutTok ?? '',
      r.grossEnergy?.uncertaintySemantics ?? '',
      r.grossEnergy?.qualifiedForGum !== undefined ? String(r.grossEnergy.qualifiedForGum) : '',
      r.incrementalEnergy?.standardUncertaintyJ ?? '',
      r.incrementalEnergy?.conservativeBoundJ ?? '',
      r.incrementalEnergy?.partialBaselineConservativeBoundJ ?? '',
      r.phaseBreakdown?.coldLoadEnergyJ ?? '',
      r.phaseBreakdown?.warmUpEnergyJ ?? '',
      r.phaseBreakdown?.prefillEnergyJ ?? '',
      r.phaseBreakdown?.decodeEnergyJ ?? '',
      r.phaseBreakdown?.teardownEnergyJ ?? '',
      r.phaseBreakdown?.prefillJPerInputToken ?? '',
      r.phaseBreakdown?.decodeJPerOutputToken ?? '',
      r.phaseBreakdown?.lifecycleOverheadJ ?? '',
      r.phaseBreakdown?.marginalInferenceEnergyJ ?? '',
      r.phaseBreakdown ? String(r.phaseBreakdown.conservationVerified) : '',
      r.phaseBreakdown?.conservationResidualJ ?? '',
      r.networkEnergy?.networkProfile?.profileId ?? 'disabled',
      r.networkEnergy?.networkProfile?.doi ?? '',
      r.networkEnergy?.networkProfile?.modelFamily ?? (r.networkEnergy ? 'volume_based' : 'none'),
      r.networkEnergy?.networkProfile?.temporalStatus ?? (r.networkEnergy ? 'user_supplied' : 'default_disabled'),
      r.networkEnergy?.networkProfile?.baseloadEnergyJ ?? '',
      r.networkEnergy?.networkProfile?.dynamicEnergyJ ?? ''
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
  const algoVer = escapeHtml(payload.metadata?.algorithmVersion || ALGORITHM_VERSION);
  const baselineVer = escapeHtml(payload.metadata?.baselineProtocolVersion || runs[0]?.protocolRecord?.baselineProtocol || BASELINE_PROTOCOL_VERSION);
  const validatorVer = escapeHtml(payload.metadata?.validatorVersion || VALIDATOR_VERSION);

  const candidateRows = candidates
    .map((c) => {
      const accVal =
        typeof c.accuracyScored === 'number'
          ? c.accuracyScored
          : typeof c.accuracy === 'number'
            ? (c.accuracy > 1 ? c.accuracy / 100 : c.accuracy)
            : typeof c.accuracyPct === 'number'
              ? c.accuracyPct / 100
              : null;
      const acc = accVal !== null ? `${(accVal * 100).toFixed(1)}%` : '—';
      const ecpcGrossVal =
        typeof c.ecpcGrossJ === 'number'
          ? c.ecpcGrossJ
          : typeof c.energyPerCorrectJ === 'number'
            ? c.energyPerCorrectJ
            : typeof c.ecpcGrossAvailableJ === 'number'
              ? c.ecpcGrossAvailableJ
              : null;
      const ecpcGross = ecpcGrossVal !== null ? `${ecpcGrossVal} J` : 'Non disponibile';
      const ecpcIncVal =
        typeof c.ecpcIncrementalJ === 'number'
          ? c.ecpcIncrementalJ
          : typeof c.ecpcIncrementalAvailableJ === 'number'
            ? c.ecpcIncrementalAvailableJ
            : null;
      const ecpcInc = ecpcIncVal !== null ? `${ecpcIncVal} J` : '—';
      const grossPerTokVal =
        typeof c.grossJPerOutputToken === 'number'
          ? c.grossJPerOutputToken
          : typeof c.energyPerOutputTokenCorrectResponsesJ === 'number'
            ? c.energyPerOutputTokenCorrectResponsesJ
            : typeof c.epclJPerToken === 'number'
              ? c.epclJPerToken
              : typeof c.energyPerOutputTokenCorrectResponsesAvailableJ === 'number'
                ? c.energyPerOutputTokenCorrectResponsesAvailableJ
                : null;
      const incPerTokVal =
        typeof c.incrementalJPerOutputToken === 'number' ? c.incrementalJPerOutputToken : null;
      const perTok =
        grossPerTokVal !== null
          ? `${grossPerTokVal} J/tok (Gross)`
          : incPerTokVal !== null
            ? `${incPerTokVal} J/tok (Inc)`
            : 'Non disponibile';
      const domain = escapeHtml(c.domain || c.energyDomain || '—');
      const isFrontier = Boolean(c.isOnFrontier || c.isOnPareto);
      return `<tr>
        <td>${escapeHtml(c.label || c.id)}</td>
        <td>${escapeHtml(c.executionTarget || '—')}</td>
        <td>${domain}</td>
        <td>${acc}</td>
        <td>${ecpcGross}</td>
        <td>${ecpcInc}</td>
        <td>${perTok}</td>
        <td>${isFrontier ? '<span class="badge valid">PARETO</span>' : '—'}</td>
      </tr>`;
    })
    .join('\n');

  const runRows = runs
    .map((r) => {
      const rawStatus = normalizeRawQualityStatus(r.rawStatus || r.qualityStatus || 'UNAVAILABLE');
      const badge = r.qualityBadge || mapRawStatusToUiBadge(rawStatus);
      const badgeCls = badge === 'VALID' ? 'valid' : badge === 'UNCERTAIN' ? 'uncertain' : 'unavail';
      const qDesc = getQualityDisplayDescriptor(rawStatus, 'en', {
        isSimulated: r.isSimulated,
        domain: r.grossEnergy?.domain,
        method: r.grossEnergy?.method
      });
      const inc = r.incrementalJoules !== null && r.incrementalJoules !== undefined ? `${r.incrementalJoules} J` : '—';
      const rAny = r as unknown as Record<string, unknown>;
      const isFailedBeforeInf = rAny._executionStatus === 'FAILED_BEFORE_INFERENCE';
      const compTokVal =
        isFailedBeforeInf
          ? 0
          : typeof rAny._completionTokensNullable === 'number'
            ? rAny._completionTokensNullable
            : (r.completionTokens ?? 0);
      const totTokDisplay =
        isFailedBeforeInf
          ? '—'
          : rAny._totalTokensNullable !== undefined
            ? (rAny._totalTokensNullable ?? '—')
            : (r.totalTokens ?? '—');
      const derived = !isFailedBeforeInf && r.evaluation
        ? computeEcpcMetrics({
            totalJoules: r.totalJoules ?? r.grossEnergy?.joules ?? null,
            incrementalJoules: r.incrementalJoules,
            isCorrect: r.evaluation.isCorrect,
            completionTokens: compTokVal
          })
        : {
            ecpcJ: null,
            ecpcGrossJ: null,
            ecpcIncrementalJ: null,
            energyPerOutputTokenCorrectResponsesJ: null,
            grossJPerOutputToken: null,
            incrementalJPerOutputToken: null,
            energyPerOutputTokenBasis: null
          };
      const evCompat = r.evaluation as (Record<string, unknown> | undefined);
      const ecpc = r.evaluation?.ecpcGrossJ ?? r.evaluation?.ecpcJ ?? derived.ecpcGrossJ;
      const ecpcInc = r.evaluation?.ecpcIncrementalJ ?? derived.ecpcIncrementalJ;
      const grossPerTok = derived.grossJPerOutputToken;
      const incPerTok = derived.incrementalJPerOutputToken;
      const legacyPerTok = r.evaluation?.energyPerOutputTokenCorrectResponsesJ ?? (evCompat?.epclJPerToken as number | null | undefined);
      const perTokDisplay =
        grossPerTok !== null
          ? `${grossPerTok} J/tok (Gross)`
          : incPerTok !== null
            ? `${incPerTok} J/tok (Inc)`
            : legacyPerTok !== null && legacyPerTok !== undefined
              ? `${legacyPerTok} J/tok`
              : 'Non disponibile';
      const compliance = r.evaluation?.complianceStatus ? r.evaluation.complianceStatus.toUpperCase() : 'N/A';
      const verdict = isFailedBeforeInf
        ? 'FAILED_BEFORE_INFERENCE'
        : r.evaluation
          ? r.evaluation.correctnessVerdict
            ? r.evaluation.correctnessVerdict.toUpperCase()
            : r.evaluation.isCorrect === true
              ? 'CORRECT'
              : r.evaluation.isCorrect === false
                ? 'INCORRECT'
                : 'UNVERIFIED'
          : 'NOT_SCORED';
      const verdictCls =
        verdict === 'CORRECT' ? 'valid' : verdict === 'INCORRECT' || verdict === 'FAILED_BEFORE_INFERENCE' ? 'unavail' : 'uncertain';
      const correctness = isFailedBeforeInf
        ? '<span class="badge unavail">FAILED_BEFORE_INFERENCE</span>'
        : r.evaluation
          ? `<small>Conf: ${escapeHtml(compliance)}</small><br/><span class="badge ${verdictCls}">${escapeHtml(verdict)}</span>`
          : '<span class="badge uncertain">NOT_SCORED</span>';
      const grossDisplay =
        !isFailedBeforeInf && typeof r.totalJoules === 'number'
          ? `${r.totalJoules} J`
          : !isFailedBeforeInf && typeof r.grossEnergy?.joules === 'number'
            ? `${r.grossEnergy.joules} J`
            : 'Non disponibile';
      const domainDisplay = r.grossEnergy?.domain && r.grossEnergy.domain !== 'unknown' ? r.grossEnergy.domain : '—';
      return `<tr>
        <td>${escapeHtml(r.runId || r.id)}</td>
        <td>${escapeHtml(r.modelName)}</td>
        <td>${escapeHtml(r.executionTarget || '—')}</td>
        <td>${escapeHtml(domainDisplay)}</td>
        <td><span class="badge ${badgeCls}">${escapeHtml(qDesc.qualityLabel)}</span><br/><small>${escapeHtml(qDesc.provenanceLabel)}</small></td>
        <td>${correctness}</td>
        <td>${escapeHtml(totTokDisplay)}</td>
        <td>${grossDisplay}</td>
        <td>${ecpc !== null && ecpc !== undefined ? `${ecpc} J` : ecpcInc !== null && ecpcInc !== undefined ? '— (Inc/Cloud)' : 'Non disponibile'}</td>
        <td>${ecpcInc !== null && ecpcInc !== undefined ? `${ecpcInc} J` : 'Non disponibile'}</td>
        <td>${escapeHtml(perTokDisplay)}</td>
        <td>${inc}</td>
        <td>${r.cloudModelledEnergy?.joules !== null && r.cloudModelledEnergy?.joules !== undefined ? `${r.cloudModelledEnergy.joules} J` : '—'}</td>
      </tr>`;
    })
    .join('\n');

  const runsWithPhases = runs.filter((r) => r.phaseBreakdown && r.phaseBreakdown.segments.length > 0);
  const phaseSection =
    runsWithPhases.length > 0
      ? `<h2>Per-Phase Energy Breakdown</h2><table><thead><tr><th>Run ID</th><th>Model</th><th>Phase</th><th>Provenance</th><th>Duration</th><th>Avg Power</th><th>Gross (J)</th><th>Incremental (J)</th><th>J / Token</th><th>Gate</th></tr></thead><tbody>${runsWithPhases
          .flatMap((r) =>
            (r.phaseBreakdown?.segments || []).map((seg) => {
              const cls =
                seg.quality.verdict === 'VALID'
                  ? 'valid'
                  : seg.quality.verdict === 'UNCERTAIN'
                    ? 'uncertain'
                    : 'unavail';
              const phaseStatusLabel = getQualityDisplayDescriptor(
                normalizeRawQualityStatus(seg.quality.rawStatus),
                'en',
                { provenance: seg.provenance }
              ).label;
              return `<tr>
                <td>${escapeHtml(r.runId || r.id)}</td>
                <td>${escapeHtml(r.modelName)}</td>
                <td>${escapeHtml(seg.phase)}</td>
                <td>${escapeHtml(seg.provenance)}</td>
                <td>${(seg.durationS * 1000).toFixed(1)} ms</td>
                <td>${seg.averagePowerW !== null ? `${seg.averagePowerW.toFixed(1)} W` : '—'}</td>
                <td>${seg.grossEnergyJ !== null ? `${seg.grossEnergyJ.toFixed(3)} J` : '—'}</td>
                <td>${seg.incrementalEnergyJ !== null ? `${seg.incrementalEnergyJ.toFixed(3)} J` : '—'}</td>
                <td>${seg.joulesPerToken !== null ? `${seg.joulesPerToken.toFixed(4)} J/tok` : '—'}</td>
                <td><span class="badge ${cls}">${escapeHtml(phaseStatusLabel)}</span></td>
              </tr>`;
            })
          )
          .join('\n')}</tbody></table>`
      : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${title}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background:#020617; color:#e2e8f0; margin:0; padding:32px; }
    .container { max-width:1200px; margin:0 auto; }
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
    <div class="meta">Generated UTC: ${generated} • Algorithm: ${algoVer} • Baseline: ${baselineVer} • Validator: ${validatorVer}</div>
    ${candidates.length > 0 ? `<h2>Pareto Comparison Summary</h2><table><thead><tr><th>Candidate</th><th>Target</th><th>Domain</th><th>Accuracy</th><th>ECPC (Gross)</th><th>ECPC (Inc)</th><th>J/tok (Correct Resp.)</th><th>Pareto</th></tr></thead><tbody>${candidateRows}</tbody></table>` : ''}
    ${runs.length > 0 ? `<h2>Measured &amp; Modelled Runs (${runs.length})</h2><table><thead><tr><th>Run ID</th><th>Model</th><th>Target</th><th>Domain</th><th>Quality Gate</th><th>Answer</th><th>Tokens</th><th>Gross</th><th>ECPC Gross</th><th>ECPC Inc</th><th>J/tok (Correct Resp.)</th><th>Incremental (Signed)</th><th>Cloud C5</th></tr></thead><tbody>${runRows}</tbody></table>` : ''}
    ${phaseSection}
  </div>
</body>
</html>`;
}

/**
 * Normalizes a snake_case `phase_breakdown` object from the Python Sensor Bridge into frontend PhaseBreakdownSummary.
 */
export function normalizeBridgePhaseBreakdown(raw: Record<string, any> | null | undefined): PhaseBreakdownSummary | null {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.segments)) return null;

  const numOrNull = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null;

  const segments: PhaseEnergySegment[] = raw.segments
    .filter((s: unknown): s is Record<string, any> => Boolean(s && typeof s === 'object'))
    .map((s) => {
      const q = (s.quality && typeof s.quality === 'object' ? s.quality : {}) as Record<string, any>;
      const rawStatus = resolveEffectiveSegmentQualityStatus(s);
      const verdict = mapRawStatusToUiBadge(rawStatus);
      return {
        phase: (typeof s.phase === 'string' && s.phase.trim() ? s.phase.trim() : 'unattributed_gap') as InferencePhase,
        provenance: (typeof s.provenance === 'string' && s.provenance.trim() ? s.provenance.trim() : 'unknown') as PhaseProvenance,
        startMonotonicS: numOrNull(s.start_monotonic_s ?? s.startMonotonicS),
        endMonotonicS: numOrNull(s.end_monotonic_s ?? s.endMonotonicS),
        durationS: Number(s.duration_s ?? s.durationS ?? 0),
        averagePowerW: numOrNull(s.average_power_w ?? s.averagePowerW),
        grossEnergyJ: numOrNull(s.gross_energy_j ?? s.grossEnergyJ),
        baselineEnergyJ: numOrNull(s.baseline_energy_j ?? s.baselineEnergyJ),
        incrementalEnergyJ: numOrNull(s.incremental_energy_j ?? s.incrementalEnergyJ),
        shareOfTotalGrossPct: numOrNull(s.share_of_total_gross_pct ?? s.shareOfTotalGrossPct),
        shareOfTotalIncrementalPct: numOrNull(
          s.share_of_total_incremental_pct ?? s.shareOfTotalIncrementalPct
        ),
        uncertaintyJ: numOrNull(s.uncertainty_j ?? s.uncertaintyJ),
        quality: {
          verdict,
          rawStatus,
          snr: numOrNull(q.snr),
          driftPercent: numOrNull(q.drift_percent ?? q.driftPercent),
          cvPercent: numOrNull(q.cv_percent ?? q.cvPercent),
          reasons: Array.isArray(q.reasons) ? q.reasons.map(String) : []
        },
        minReliableDurationS: Number(s.min_reliable_duration_s ?? s.minReliableDurationS ?? 0.15),
        tokens: numOrNull(s.tokens),
        joulesPerToken: numOrNull(s.joules_per_token ?? s.joulesPerToken),
        grossJoulesPerToken: numOrNull(s.gross_joules_per_token ?? s.grossJoulesPerToken),
        ollamaReportedDurationS: numOrNull(s.ollama_reported_duration_s ?? s.ollamaReportedDurationS)
      };
    });

  const derivePhaseEnergy = (target: InferencePhase): number | null => {
    const matched = segments.filter((seg) => seg.phase === target);
    if (matched.length === 0) return null;
    if (
      !matched.every(
        (seg) => seg.quality.rawStatus === 'VALID' || seg.quality.rawStatus === 'QUALIFIED'
      )
    ) {
      return null;
    }
    if (matched.every((seg) => seg.incrementalEnergyJ !== null)) {
      return Number(
        matched.reduce((acc, seg) => acc + (seg.incrementalEnergyJ ?? 0), 0).toFixed(6)
      );
    }
    if (matched.every((seg) => seg.grossEnergyJ !== null)) {
      return Number(matched.reduce((acc, seg) => acc + (seg.grossEnergyJ ?? 0), 0).toFixed(6));
    }
    return null;
  };

  const derivePhaseJPerTok = (target: InferencePhase): number | null => {
    const matched = segments.filter(
      (seg) =>
        seg.phase === target &&
        (seg.quality.rawStatus === 'VALID' || seg.quality.rawStatus === 'QUALIFIED') &&
        seg.incrementalEnergyJ !== null &&
        seg.tokens !== null &&
        seg.tokens > 0
    );
    if (matched.length === 0) return null;
    const totalTok = matched.reduce((acc, seg) => acc + (seg.tokens ?? 0), 0);
    if (totalTok <= 0) return null;
    const sumInc = matched.reduce((acc, seg) => acc + (seg.incrementalEnergyJ ?? 0), 0);
    return Number((sumInc / totalTok).toFixed(6));
  };

  const coldLoadEnergyJ =
    numOrNull(raw.cold_load_energy_j ?? raw.coldLoadEnergyJ) ?? derivePhaseEnergy('cold_load');
  const warmUpEnergyJ =
    numOrNull(raw.warm_up_energy_j ?? raw.warmUpEnergyJ) ?? derivePhaseEnergy('warm_up');
  const prefillEnergyJ =
    numOrNull(raw.prefill_energy_j ?? raw.prefillEnergyJ) ?? derivePhaseEnergy('prefill');
  const decodeEnergyJ =
    numOrNull(raw.decode_energy_j ?? raw.decodeEnergyJ) ?? derivePhaseEnergy('decode');
  const teardownEnergyJ =
    numOrNull(raw.teardown_energy_j ?? raw.teardownEnergyJ) ?? derivePhaseEnergy('teardown');
  const prefillJPerInputToken =
    numOrNull(raw.prefill_j_per_input_token ?? raw.prefillJPerInputToken) ??
    derivePhaseJPerTok('prefill');
  const decodeJPerOutputToken =
    numOrNull(raw.decode_j_per_output_token ?? raw.decodeJPerOutputToken) ??
    derivePhaseJPerTok('decode');

  const overheadParts = [coldLoadEnergyJ, teardownEnergyJ].filter(
    (v): v is number => v !== null
  );
  const marginalParts = [prefillEnergyJ, decodeEnergyJ].filter(
    (v): v is number => v !== null
  );

  return {
    schemaVersion: 'casualwatt.phase-breakdown/1',
    segments,
    totalDurationS: Number(raw.total_duration_s ?? raw.totalDurationS ?? 0),
    totalGrossEnergyJ: numOrNull(raw.total_gross_energy_j ?? raw.totalGrossEnergyJ),
    totalBaselineEnergyJ: numOrNull(raw.total_baseline_energy_j ?? raw.totalBaselineEnergyJ),
    totalIncrementalEnergyJ: numOrNull(raw.total_incremental_energy_j ?? raw.totalIncrementalEnergyJ),
    conservationVerified: Boolean(raw.conservation_verified ?? raw.conservationVerified ?? false),
    conservationResidualJ: numOrNull(raw.conservation_residual_j ?? raw.conservationResidualJ),
    prefillJPerInputToken,
    decodeJPerOutputToken,
    coldLoadEnergyJ,
    warmUpEnergyJ,
    prefillEnergyJ,
    decodeEnergyJ,
    teardownEnergyJ,
    lifecycleOverheadJ:
      numOrNull(raw.lifecycle_overhead_j ?? raw.lifecycleOverheadJ) ??
      (overheadParts.length > 0 ? Number(overheadParts.reduce((a, b) => a + b, 0).toFixed(6)) : null),
    marginalInferenceEnergyJ:
      numOrNull(raw.marginal_inference_energy_j ?? raw.marginalInferenceEnergyJ) ??
      (marginalParts.length > 0 ? Number(marginalParts.reduce((a, b) => a + b, 0).toFixed(6)) : null)
  };
}

/**
 * Builds an explicitly-marked modelled phase breakdown for non-Bridge local runs, simulations, or cloud runs.
 * Non-bypassable invariant: modelled segments NEVER emit rawStatus === 'VALID'.
 */
export function buildModelledPhaseBreakdown(params: {
  phases: Array<{
    phase: InferencePhase;
    durationS: number;
    powerW: number | null;
    grossEnergyJ?: number | null;
    tokens?: number | null;
    ollamaReportedDurationS?: number | null;
    provenance?: PhaseProvenance;
    notApplicableReason?: string;
  }>;
  baselineWatts: number | null;
  baselineUncertaintyW?: number | null;
  minReliableDurationS?: number;
  note?: string;
}): PhaseBreakdownSummary {
  const minRel = params.minReliableDurationS ?? 0.15;
  const computed = params.phases.map((p) => {
    const prov: PhaseProvenance = p.provenance || 'modelled_timing_split';
    if (prov === 'not_applicable') {
      return {
        phase: p.phase,
        provenance: prov,
        durationS: 0,
        powerW: null as number | null,
        grossJ: null as number | null,
        baseJ: null as number | null,
        incJ: null as number | null,
        uncJ: null as number | null,
        tokens: p.tokens ?? null,
        ollamaDur: p.ollamaReportedDurationS ?? null,
        notApplicableReason: p.notApplicableReason || 'not_applicable_remote_service'
      };
    }
    const dur = Math.max(0, p.durationS);
    const grossJ =
      typeof p.grossEnergyJ === 'number' && Number.isFinite(p.grossEnergyJ)
        ? p.grossEnergyJ
        : p.powerW !== null
          ? Number((p.powerW * dur).toFixed(6))
          : null;
    const baseJ =
      params.baselineWatts !== null && grossJ !== null
        ? Number((params.baselineWatts * dur).toFixed(6))
        : null;
    const incJ =
      grossJ !== null && baseJ !== null ? Number((grossJ - baseJ).toFixed(6)) : null;
    const avgP = dur > 0 && grossJ !== null ? Number((grossJ / dur).toFixed(2)) : p.powerW;
    const uncJ =
      params.baselineUncertaintyW && dur > 0
        ? Number((params.baselineUncertaintyW * dur).toFixed(6))
        : grossJ !== null
          ? Number((Math.abs(grossJ) * 0.15).toFixed(6))
          : null;
    return {
      phase: p.phase,
      provenance: prov,
      durationS: dur,
      powerW: avgP,
      grossJ,
      baseJ,
      incJ,
      uncJ,
      tokens: p.tokens ?? null,
      ollamaDur: p.ollamaReportedDurationS ?? null,
      notApplicableReason: null as string | null
    };
  });

  const measuredOrModelled = computed.filter((c) => c.grossJ !== null);
  const totalDur = computed.reduce((acc, c) => acc + c.durationS, 0);
  const totalGross =
    measuredOrModelled.length > 0
      ? Number(measuredOrModelled.reduce((acc, c) => acc + (c.grossJ || 0), 0).toFixed(6))
      : null;
  const totalBase =
    measuredOrModelled.length > 0 && measuredOrModelled.every((c) => c.baseJ !== null)
      ? Number(measuredOrModelled.reduce((acc, c) => acc + (c.baseJ || 0), 0).toFixed(6))
      : null;
  const totalInc =
    measuredOrModelled.length > 0 && measuredOrModelled.every((c) => c.incJ !== null)
      ? Number(measuredOrModelled.reduce((acc, c) => acc + (c.incJ || 0), 0).toFixed(6))
      : null;

  const segments: PhaseEnergySegment[] = computed.map((c) => {
    const reasons: string[] = [];
    let rawStatus: RawQualityStatus = 'QUALIFIED';

    if (c.provenance === 'not_applicable' || c.grossJ === null) {
      rawStatus = 'UNAVAILABLE';
      reasons.push(c.notApplicableReason || 'phase_energy_unavailable');
    } else {
      reasons.push(params.note || 'modelled_phase_power_profile_not_direct_counter');
      if (c.durationS > 0 && c.durationS < minRel) {
        reasons.push(
          `phase_duration_below_sensor_reliability_window (${(c.durationS * 1000).toFixed(1)}ms < ${(minRel * 1000).toFixed(0)}ms)`
        );
        if (c.durationS < minRel * 0.25) {
          rawStatus = 'INCONCLUSIVE';
        }
      }
      if (c.incJ !== null && c.incJ < 0) {
        reasons.push('negative_incremental_energy_retained_never_clamped');
        rawStatus = 'INCONCLUSIVE';
      }
    }

    const snr =
      c.incJ !== null && c.uncJ !== null && c.uncJ > 0
        ? Number((Math.abs(c.incJ) / c.uncJ).toFixed(2))
        : null;
    const refEnergy = c.incJ !== null ? c.incJ : c.grossJ;
    const jPerTok =
      refEnergy !== null && c.tokens !== null && c.tokens > 0
        ? Number((refEnergy / c.tokens).toFixed(6))
        : null;
    const grossJPerTok =
      c.grossJ !== null && c.tokens !== null && c.tokens > 0
        ? Number((c.grossJ / c.tokens).toFixed(6))
        : null;

    return {
      phase: c.phase,
      provenance: c.provenance,
      startMonotonicS: null,
      endMonotonicS: null,
      durationS: Number(c.durationS.toFixed(6)),
      averagePowerW: c.powerW,
      grossEnergyJ: c.grossJ,
      baselineEnergyJ: c.baseJ,
      incrementalEnergyJ: c.incJ,
      shareOfTotalGrossPct:
        c.grossJ !== null && totalGross && totalGross > 0
          ? Number(((c.grossJ / totalGross) * 100).toFixed(2))
          : null,
      shareOfTotalIncrementalPct:
        c.incJ !== null && totalInc !== null && Math.abs(totalInc) > 1e-9
          ? Number(((c.incJ / totalInc) * 100).toFixed(2))
          : null,
      uncertaintyJ: c.uncJ,
      quality: {
        verdict: mapRawStatusToUiBadge(rawStatus),
        rawStatus,
        snr,
        driftPercent: null,
        cvPercent: null,
        reasons
      },
      minReliableDurationS: minRel,
      tokens: c.tokens,
      joulesPerToken: jPerTok,
      grossJoulesPerToken: grossJPerTok,
      ollamaReportedDurationS: c.ollamaDur
    };
  });

  const pickEnergy = (phase: InferencePhase): number | null => {
    const seg = segments.find((s) => s.phase === phase);
    if (!seg) return null;
    if (seg.incrementalEnergyJ !== null) return seg.incrementalEnergyJ;
    return seg.grossEnergyJ;
  };

  const coldE = pickEnergy('cold_load');
  const warmE = pickEnergy('warm_up');
  const prefillE = pickEnergy('prefill');
  const decodeE = pickEnergy('decode');
  const teardownE = pickEnergy('teardown');
  const overheadParts = [coldE, teardownE].filter((v): v is number => v !== null);
  const marginalParts = [prefillE, decodeE].filter((v): v is number => v !== null);

  return {
    schemaVersion: 'casualwatt.phase-breakdown/1',
    segments,
    totalDurationS: Number(totalDur.toFixed(6)),
    totalGrossEnergyJ: totalGross,
    totalBaselineEnergyJ: totalBase,
    totalIncrementalEnergyJ: totalInc,
    conservationVerified: totalGross !== null,
    conservationResidualJ: totalGross !== null ? 0 : null,
    prefillJPerInputToken: segments.find((s) => s.phase === 'prefill')?.joulesPerToken ?? null,
    decodeJPerOutputToken: segments.find((s) => s.phase === 'decode')?.joulesPerToken ?? null,
    coldLoadEnergyJ: coldE,
    warmUpEnergyJ: warmE,
    prefillEnergyJ: prefillE,
    decodeEnergyJ: decodeE,
    teardownEnergyJ: teardownE,
    lifecycleOverheadJ:
      overheadParts.length > 0 ? Number(overheadParts.reduce((a, b) => a + b, 0).toFixed(6)) : null,
    marginalInferenceEnergyJ:
      marginalParts.length > 0 ? Number(marginalParts.reduce((a, b) => a + b, 0).toFixed(6)) : null
  };
}

/**
 * Computes effective energy per request amortizing one-time cold-load + teardown overhead over N requests.
 * Excludes warm_up from steady-state marginal inference energy.
 */
export function computeAmortizedEnergyPerRequest(
  breakdown: PhaseBreakdownSummary | null | undefined,
  nRequests: number
): number | null {
  if (!breakdown || nRequests < 1 || breakdown.marginalInferenceEnergyJ === null) return null;
  const overhead = breakdown.lifecycleOverheadJ ?? 0;
  return Number((breakdown.marginalInferenceEnergyJ + overhead / nRequests).toFixed(4));
}

