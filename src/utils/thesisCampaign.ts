/**
 * Multi-Environment Thesis Campaign launcher generators, lossless 5-phase segment
 * extractors, statistical aggregation (Wilson 95% CI, same-silicon EMI vs RAPL
 * cross-validation, domain-partitioned Pareto), and LaTeX / Markdown / HTML / CSV exporters.
 */
import {
  normalizeBridgePhaseBreakdown,
  resolveEffectiveRunQualityStatus,
  resolveEffectiveSegmentQualityStatus
} from './energyCalculator';

export type CampaignEnvironmentProfile =
  | 'windows_cpu_emi'
  | 'linux_live_cpu_rapl'
  | 'colab_gpu_nvml';

export type CampaignSuitePreset = 'quick' | 'thesis' | 'cleanroom';
export type CampaignBaselineMode = 'both' | 'v2' | 'v1' | 'none';

export interface ThesisCampaignConfig {
  environment: CampaignEnvironmentProfile;
  suite: CampaignSuitePreset;
  models: string[];
  replicates: number;
  warmup: number;
  baselineMode: CampaignBaselineMode;
  baselineMinDurationS: number;
  baselinePostCooldownS: number;
  cooldownS: number;
  phaseCooldownS: number;
  enablePhases: boolean;
  teardownTailS: number;
  noThink: boolean;
  outputDir: string;
  ollamaHost: string;
}

export interface CampaignPhaseSegment {
  phase: string;
  provenance: string;
  start_monotonic_s?: number | null;
  end_monotonic_s?: number | null;
  duration_s: number | null;
  average_power_w: number | null;
  gross_energy_j: number | null;
  baseline_energy_j: number | null;
  incremental_energy_j: number | null;
  share_of_total_gross_pct: number | null;
  share_of_total_incremental_pct: number | null;
  uncertainty_j: number | null;
  tokens: number | null;
  joules_per_token: number | null;
  gross_joules_per_token: number | null;
  ollama_reported_duration_s: number | null;
  min_reliable_duration_s: number | null;
  quality?: {
    verdict?: string;
    raw_status?: string;
    reasons?: string[];
  };
}

export interface CampaignPhaseBreakdown {
  schema_version?: string;
  segments?: CampaignPhaseSegment[];
  total_duration_s?: number | null;
  total_gross_energy_j?: number | null;
  total_baseline_energy_j?: number | null;
  total_incremental_energy_j?: number | null;
  conservation_verified?: boolean | null;
  conservation_residual_j?: number | null;
  prefill_j_per_input_token?: number | null;
  decode_j_per_output_token?: number | null;
  cold_load_energy_j?: number | null;
  warm_up_energy_j?: number | null;
  prefill_energy_j?: number | null;
  decode_energy_j?: number | null;
  teardown_energy_j?: number | null;
  lifecycle_overhead_j?: number | null;
  marginal_inference_energy_j?: number | null;
  checkpoints?: Array<Record<string, unknown>>;
}

export interface CampaignPhaseProfile {
  recorded_at_utc?: string;
  environment_profile: string;
  model_name: string;
  baseline_protocol: string;
  prompt_id?: string;
  energy_method?: string;
  energy_domain?: string;
  prompt_tokens?: number;
  completion_tokens?: number;
  teardown_tail_s?: number;
  baseline_power_w?: number | null;
  amortization_curve?: Record<string, number | null>;
  phase_breakdown: CampaignPhaseBreakdown;
}

export interface CampaignRunRecord {
  timestamp_utc?: string;
  environment_profile?: string;
  experiment_phase?: string;
  baseline_protocol?: string;
  target_id?: string;
  target_type?: string;
  model_name?: string;
  prompt_id?: string;
  task_class?: string;
  prompt_category?: string;
  replicate?: number;
  status?: string;
  error?: string | null;
  latency_s?: number | null;
  load_duration_s?: number | null;
  prompt_eval_duration_s?: number | null;
  eval_duration_s?: number | null;
  ttft_s?: number | null;
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
  energy_method?: string;
  energy_domain?: string;
  energy_kind?: string;
  gross_energy_j?: number | null;
  baseline_power_w?: number | null;
  baseline_pre_cv_pct?: number | null;
  baseline_post_cv_pct?: number | null;
  baseline_drift_pct?: number | null;
  baseline_stability?: string;
  baseline_energy_j?: number | null;
  net_or_modelled_energy_j?: number | null;
  cold_load_energy_j?: number | null;
  warm_up_energy_j?: number | null;
  prefill_energy_j?: number | null;
  decode_energy_j?: number | null;
  teardown_energy_j?: number | null;
  prefill_j_per_input_token?: number | null;
  decode_j_per_output_token?: number | null;
  lifecycle_overhead_j?: number | null;
  marginal_inference_energy_j?: number | null;
  conservation_verified?: boolean | null;
  conservation_residual_j?: number | null;
  phase_breakdown?: CampaignPhaseBreakdown | null;
  uncertainty_j?: number | null;
  quality_verdict?: string;
  quality_raw_status?: string;
  energy_notes?: string;
  auto_correct?: boolean | null;
  l1_compliant?: boolean | null;
  correctness_note?: string;
}

export interface LoadedThesisCampaign {
  id: string;
  fileName: string;
  schema_version?: string;
  saved_at_utc?: string;
  environment_profile?: string;
  metadata?: {
    started_at_utc?: string;
    finished_at_utc?: string;
    environment_profile?: string;
    host?: {
      system?: string;
      release?: string;
      machine?: string;
      processor?: string;
    };
    sensor_probe?: {
      primary_available?: boolean;
      primary_method?: string;
      primary_domain?: string;
    };
    quiescence_check?: {
      quiet_ready?: boolean;
    };
  };
  runs: CampaignRunRecord[];
  phase_profiles: CampaignPhaseProfile[];
  baseline_comparison?: Array<Record<string, unknown>>;
}

export interface PartitionedSummaryRow {
  environmentProfile: string;
  environmentLabel: string;
  targetId: string;
  modelName: string;
  baselineProtocol: string;
  energyMethod: string;
  energyDomain: string;
  totalRuns: number;
  okRuns: number;
  validRuns: number;
  validRatePct: number | null;
  verifiableRuns: number;
  correctRuns: number;
  accuracyPct: number | null;
  wilsonLowPct: number | null;
  wilsonHighPct: number | null;
  latencyMeanS: number | null;
  baselinePowerMeanW: number | null;
  baselinePreCvMeanPct: number | null;
  baselineDriftMeanPct: number | null;
  grossEnergyMeanJ: number | null;
  netEnergyMeanJ: number | null;
  uncertaintyMeanJ: number | null;
  energyPerTokenMeanJ: number | null;
  ecpcJ: number | null;
  prefillEnergyMeanJ: number | null;
  decodeEnergyMeanJ: number | null;
  conservationAllVerified: boolean | null;
}

export interface EmiVsRaplCrossValRow {
  modelName: string;
  baselineProtocol: string;
  emiBaselineW: number | null;
  raplBaselineW: number | null;
  baselineDeltaPct: number | null;
  emiNetJ: number | null;
  raplNetJ: number | null;
  netDeltaJ: number | null;
  netDeltaPct: number | null;
  emiGrossJ: number | null;
  raplGrossJ: number | null;
  grossDeltaPct: number | null;
  emiDriftPct: number | null;
  raplDriftPct: number | null;
  emiValidRatePct: number | null;
  raplValidRatePct: number | null;
}

export interface ParetoPartitionPoint {
  modelName: string;
  targetId: string;
  accuracyPct: number;
  wilsonLowPct: number | null;
  wilsonHighPct: number | null;
  ecpcJ: number;
  isParetoOptimal: boolean;
  dominatedBy: string[];
}

export interface ParetoPartitionGroup {
  partitionId: string;
  environmentProfile: string;
  environmentLabel: string;
  energyMethod: string;
  energyDomain: string;
  baselineProtocol: string;
  candidates: ParetoPartitionPoint[];
}

export interface PhaseSegmentCsvRow {
  campaignStamp: string;
  environmentProfile: string;
  sourceType: 'phase_profile' | 'measured_run';
  modelName: string;
  baselineProtocol: string;
  promptId: string;
  replicate: number | string;
  energyMethod: string;
  energyDomain: string;
  phase: string;
  provenance: string;
  durationS: number | null;
  averagePowerW: number | null;
  grossEnergyJ: number | null;
  baselineEnergyJ: number | null;
  incrementalEnergyJ: number | null;
  shareGrossPct: number | null;
  shareIncPct: number | null;
  uncertaintyJ: number | null;
  tokens: number | null;
  joulesPerToken: number | null;
  grossJoulesPerToken: number | null;
  ollamaReportedDurationS: number | null;
  minReliableDurationS: number | null;
  qualityVerdict: string;
  qualityRawStatus: string;
  qualityReasons: string;
  conservationVerified: boolean | null;
  conservationResidualJ: number | null;
  lifecycleOverheadJ: number | null;
  marginalInferenceEnergyJ: number | null;
  amortizedN1J: number | null;
  amortizedN10J: number | null;
  amortizedN50J: number | null;
  amortizedN100J: number | null;
}

export interface MultiEnvThesisReport {
  generatedAtUtc: string;
  environments: Array<{
    id: string;
    fileName: string;
    environmentProfile: string;
    environmentLabel: string;
    hostOs: string;
    primaryMethod: string;
    primaryDomain: string;
    quiescenceReady: boolean | null;
    totalRuns: number;
    phaseProfilesCount: number;
  }>;
  partitionedSummaries: PartitionedSummaryRow[];
  emiVsRaplCrossValidation: EmiVsRaplCrossValRow[];
  baselineComparisons: Array<Record<string, unknown>>;
  phaseProfiles: CampaignPhaseProfile[];
  phaseSegments: PhaseSegmentCsvRow[];
  paretoByPartition: ParetoPartitionGroup[];
  totalRuns: number;
  totalPhaseSegments: number;
  allConservationVerified: boolean | null;
}

export const ENVIRONMENT_META: Record<
  CampaignEnvironmentProfile,
  {
    labelIt: string;
    labelEn: string;
    shortLabel: string;
    sensorLabel: string;
    domainLabel: string;
    minPhaseWindowS: number;
    recommendedModels: string[];
    defaultOutputDir: string;
    accentColor: string;
  }
> = {
  windows_cpu_emi: {
    labelIt: 'Windows 11 — CPU (Windows EMI)',
    labelEn: 'Windows 11 — CPU (Windows EMI)',
    shortLabel: 'Windows 11 EMI',
    sensorLabel: 'Windows EMI (IOCTL V2, pWh)',
    domainLabel: 'cpu_package',
    minPhaseWindowS: 0.15,
    recommendedModels: [
      'functiongemma:270m',
      'hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest',
      'llama3.2:3b'
    ],
    defaultOutputDir: 'casualwatt_campaigns/windows11_emi',
    accentColor: '#10b981'
  },
  linux_live_cpu_rapl: {
    labelIt: 'Linux Live USB — CPU (Linux RAPL)',
    labelEn: 'Linux Live USB — CPU (Linux RAPL)',
    shortLabel: 'Linux Live RAPL',
    sensorLabel: 'Linux powercap RAPL (package-*)',
    domainLabel: 'cpu_package',
    minPhaseWindowS: 0.15,
    recommendedModels: [
      'functiongemma:270m',
      'hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest',
      'llama3.2:3b'
    ],
    defaultOutputDir: '/mnt/usb_persist/casualwatt_linux_rapl',
    accentColor: '#06b6d4'
  },
  colab_gpu_nvml: {
    labelIt: 'Google Colab — GPU NVIDIA T4 (NVML)',
    labelEn: 'Google Colab — NVIDIA T4 GPU (NVML)',
    shortLabel: 'Colab T4 NVML',
    sensorLabel: 'NVIDIA NVML (TotalEnergy mJ, Δt ≥ 1.0s)',
    domainLabel: 'gpu_nvml',
    minPhaseWindowS: 1.0,
    recommendedModels: [
      'llama3.2:3b',
      'qwen2.5:7b-instruct-q4_K_M',
      'mistral:7b-instruct-q4_K_M'
    ],
    defaultOutputDir: '/content/drive/MyDrive/casualwatt_colab_t4',
    accentColor: '#f59e0b'
  }
};

export function getEnvironmentLabel(profile: string, lang: 'it' | 'en' = 'it'): string {
  if (profile in ENVIRONMENT_META) {
    const meta = ENVIRONMENT_META[profile as CampaignEnvironmentProfile];
    return lang === 'it' ? meta.labelIt : meta.labelEn;
  }
  if (profile === 'cloud_api') return 'Cloud API';
  return profile || 'unknown';
}

export function inferCampaignEnvironment(camp: Partial<LoadedThesisCampaign>): string {
  const explicit = String(
    camp.environment_profile || camp.metadata?.environment_profile || ''
  )
    .trim()
    .toLowerCase();
  if (
    explicit === 'windows_cpu_emi' ||
    explicit === 'linux_live_cpu_rapl' ||
    explicit === 'colab_gpu_nvml' ||
    explicit === 'cloud_api'
  ) {
    return explicit;
  }
  const sys = String(camp.metadata?.host?.system || '').toLowerCase();
  const method = String(camp.metadata?.sensor_probe?.primary_method || '').toLowerCase();
  const domain = String(camp.metadata?.sensor_probe?.primary_domain || '').toLowerCase();
  if (method.includes('nvml') || domain.includes('gpu')) return 'colab_gpu_nvml';
  if (sys.includes('windows') || method.includes('emi')) return 'windows_cpu_emi';
  if (sys.includes('linux') || method.includes('rapl')) return 'linux_live_cpu_rapl';
  const firstRun = (camp.runs || []).find((r) => r.energy_method || r.energy_domain);
  if (firstRun) {
    const rm = String(firstRun.energy_method || '').toLowerCase();
    const rd = String(firstRun.energy_domain || '').toLowerCase();
    if (rm.includes('nvml') || rd.includes('gpu')) return 'colab_gpu_nvml';
    if (rm.includes('emi')) return 'windows_cpu_emi';
    if (rm.includes('rapl')) return 'linux_live_cpu_rapl';
  }
  return 'unknown';
}

export function computeWilsonCi95Pct(correct: number, total: number): [number, number] | null {
  if (total <= 0) return null;
  const z = 1.959963984540054;
  const z2 = z * z;
  const p = correct / total;
  const denom = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total)) / denom;
  return [
    Number((Math.max(0, center - half) * 100).toFixed(2)),
    Number((Math.min(1, center + half) * 100).toFixed(2))
  ];
}

export function computeAmortizedEnergyJ(
  overheadJ: number | null | undefined,
  marginalJ: number | null | undefined,
  n: number
): number | null {
  if (marginalJ === null || marginalJ === undefined || !Number.isFinite(marginalJ) || n < 1) {
    return null;
  }
  const ov = typeof overheadJ === 'number' && Number.isFinite(overheadJ) ? overheadJ : 0;
  return marginalJ + ov / n;
}

function toNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const parsed = Number(v);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function meanOf(arr: number[]): number | null {
  if (arr.length === 0) return null;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}

function inferEnvFromPhase2Payload(parsed: Record<string, unknown>): CampaignEnvironmentProfile | string {
  const host = (parsed.host && typeof parsed.host === 'object' ? parsed.host : {}) as Record<string, unknown>;
  const sp = (
    parsed.sensor_probe && typeof parsed.sensor_probe === 'object' ? parsed.sensor_probe : {}
  ) as Record<string, unknown>;
  const sys = String(host.system || '').toLowerCase();
  const method = String(sp.method || '').toLowerCase();
  const domain = String(sp.domain || '').toLowerCase();
  if (method.includes('nvml') || domain.includes('gpu')) return 'colab_gpu_nvml';
  if (sys.includes('windows') || method.includes('emi')) return 'windows_cpu_emi';
  if (sys.includes('linux') || method.includes('rapl')) return 'linux_live_cpu_rapl';
  return 'unknown';
}

export function parseLoadedCampaignPayload(
  parsed: Record<string, unknown>,
  fileName: string,
  lang: 'it' | 'en' = 'it',
  idOverride?: string
): LoadedThesisCampaign {
  const isIt = lang === 'it';
  const baseId = idOverride || `${fileName}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  // Support NCAS Generalization (SCM Continuous & SMT Constraints) paired campaign JSON
  if (
    typeof parsed.suiteType === 'string' &&
    parsed.summaryByStrategy &&
    typeof parsed.summaryByStrategy === 'object' &&
    Array.isArray(parsed.runs)
  ) {
    const rawList = parsed.runs as Array<Record<string, unknown>>;
    const suiteId = String(parsed.suiteId || parsed.suiteType);
    const modelBase = String(parsed.model || 'unknown-model');
    const converted: CampaignRunRecord[] = rawList.map((r, idx) => {
      const strat = String(r.strategyId || 'unknown');
      const verdict = (r.verdict && typeof r.verdict === 'object' ? r.verdict : {}) as Record<string, unknown>;
      const latMs = toNum(r.latencyMs);
      const grossJ = toNum(r.energyJoules);
      const incJ = toNum(r.incrementalEnergyJoules);
      const overallOk =
        typeof verdict.overall_correct === 'boolean'
          ? verdict.overall_correct
          : typeof verdict.overallCorrect === 'boolean'
            ? verdict.overallCorrect
            : null;
      const eSource = String(r.energySource || 'unmeasured');
      const qRaw =
        eSource === 'casualwatt_bridge'
          ? String(r.energyQuality || 'VALID').toUpperCase()
          : 'UNAVAILABLE';
      return {
        timestamp_utc: typeof parsed.savedAtUtc === 'string' ? parsed.savedAtUtc : new Date().toISOString(),
        environment_profile: `ncas_gen_${String(parsed.backend || 'local')}`,
        experiment_phase: String(parsed.split || 'held-out'),
        baseline_protocol: eSource === 'casualwatt_bridge' ? 'baseline_v2' : 'none',
        target_id: `${String(r.model || modelBase)} · ${strat}`,
        target_type: String(r.backend || parsed.backend || 'local_llamacpp'),
        model_name: `${String(r.model || modelBase)} · ${strat}`,
        prompt_id: String(r.taskId || `task_${idx + 1}`),
        task_class: String(r.suiteType || parsed.suiteType),
        prompt_category: String(r.variant || 'base'),
        replicate: 1,
        status: 'ok',
        error: null,
        latency_s: latMs !== null ? Number((latMs / 1000).toFixed(4)) : null,
        prompt_tokens: toNum(r.promptTokens),
        completion_tokens: toNum(r.completionTokens),
        energy_method: eSource === 'casualwatt_bridge' ? 'casualwatt_bridge' : 'unavailable',
        energy_domain:
          typeof r.energyDomain === 'string' && r.energyDomain
            ? r.energyDomain
            : eSource === 'casualwatt_bridge'
              ? 'host_emi'
              : 'unavailable',
        energy_kind: eSource === 'casualwatt_bridge' ? 'measured' : 'unknown',
        gross_energy_j: grossJ,
        net_or_modelled_energy_j: incJ,
        quality_verdict: eSource === 'casualwatt_bridge' ? String(r.energyQuality || 'valid') : 'unavailable',
        quality_raw_status: qRaw,
        auto_correct: overallOk,
        l1_compliant: overallOk,
        correctness_note: [
          verdict.failure_category && verdict.failure_category !== 'none'
            ? String(verdict.failure_category)
            : null,
          verdict.expected_value !== undefined && verdict.expected_value !== null
            ? `expected=${verdict.expected_value}`
            : null,
          verdict.extracted_value !== undefined && verdict.extracted_value !== null
            ? `got=${verdict.extracted_value}`
            : null
        ]
          .filter(Boolean)
          .join(' · ')
      };
    });

    return {
      id: baseId,
      fileName,
      schema_version: String(parsed.oracleVersion || 'ncas-generalization/1.0'),
      saved_at_utc: typeof parsed.savedAtUtc === 'string' ? parsed.savedAtUtc : undefined,
      environment_profile: `ncas_gen_${String(parsed.backend || 'local')}`,
      metadata: {
        environment_profile: `ncas_gen_${String(parsed.backend || 'local')}`,
        started_at_utc: typeof parsed.savedAtUtc === 'string' ? parsed.savedAtUtc : undefined
      },
      runs: converted,
      phase_profiles: [],
      baseline_comparison: []
    };
  }

  if (Array.isArray(parsed.runs)) {
    return {
      id: baseId,
      fileName,
      schema_version: typeof parsed.schema_version === 'string' ? parsed.schema_version : undefined,
      saved_at_utc: typeof parsed.saved_at_utc === 'string' ? parsed.saved_at_utc : undefined,
      environment_profile:
        typeof parsed.environment_profile === 'string' ? parsed.environment_profile : undefined,
      metadata:
        parsed.metadata && typeof parsed.metadata === 'object'
          ? (parsed.metadata as LoadedThesisCampaign['metadata'])
          : undefined,
      runs: parsed.runs as CampaignRunRecord[],
      phase_profiles: Array.isArray(parsed.phase_profiles)
        ? (parsed.phase_profiles as CampaignPhaseProfile[])
        : [],
      baseline_comparison: Array.isArray(parsed.baseline_comparison)
        ? (parsed.baseline_comparison as Array<Record<string, unknown>>)
        : []
    };
  }

  // Support casualwatt.phase2-lifecycle/1.0 (five_phase_runs[] + amortization_bursts[])
  if (
    Array.isArray(parsed.five_phase_runs) ||
    String(parsed.schema_version || '').startsWith('casualwatt.phase2-lifecycle')
  ) {
    const envProfile = inferEnvFromPhase2Payload(parsed);
    const host = (parsed.host && typeof parsed.host === 'object' ? parsed.host : {}) as Record<string, unknown>;
    const sp = (
      parsed.sensor_probe && typeof parsed.sensor_probe === 'object' ? parsed.sensor_probe : {}
    ) as Record<string, unknown>;
    const qc = (
      parsed.quiescence_check && typeof parsed.quiescence_check === 'object'
        ? parsed.quiescence_check
        : {}
    ) as Record<string, unknown>;

    const fivePhaseRuns = Array.isArray(parsed.five_phase_runs)
      ? (parsed.five_phase_runs as Array<Record<string, unknown>>)
      : [];
    const bursts = Array.isArray(parsed.amortization_bursts)
      ? (parsed.amortization_bursts as Array<Record<string, unknown>>)
      : [];

    const convertedRuns: CampaignRunRecord[] = [];
    const byModelPrefill = new Map<string, number[]>();
    const byModelDecode = new Map<string, number[]>();
    const byModelPrefillJTok = new Map<string, number[]>();
    const byModelDecodeJTok = new Map<string, number[]>();

    for (const fp of fivePhaseRuns) {
      const modelName = String(fp.model_name || 'unknown');
      const pbRaw = (
        fp.phase_breakdown && typeof fp.phase_breakdown === 'object'
          ? { ...(fp.phase_breakdown as Record<string, unknown>) }
          : {}
      ) as CampaignPhaseBreakdown;
      const segs = Array.isArray(pbRaw.segments) ? pbRaw.segments : [];
      const segVal = (name: string): number | null => {
        const match = segs.find((s) => String(s.phase || '').toLowerCase() === name);
        if (!match) return null;
        return toNum(match.incremental_energy_j) ?? toNum(match.gross_energy_j);
      };

      const coldE = toNum(pbRaw.cold_load_energy_j) ?? segVal('cold_load');
      const warmE = toNum(pbRaw.warm_up_energy_j) ?? segVal('warm_up');
      const prefillE = toNum(pbRaw.prefill_energy_j) ?? segVal('prefill');
      const decodeE = toNum(pbRaw.decode_energy_j) ?? segVal('decode');
      const teardownE = toNum(pbRaw.teardown_energy_j) ?? segVal('teardown');
      const pTok = toNum(fp.prompt_tokens);
      const cTok = toNum(fp.completion_tokens);
      const preJTok =
        toNum(pbRaw.prefill_j_per_input_token) ??
        (prefillE !== null && pTok !== null && pTok > 0 ? prefillE / pTok : null);
      const decJTok =
        toNum(pbRaw.decode_j_per_output_token) ??
        (decodeE !== null && cTok !== null && cTok > 0 ? decodeE / cTok : null);
      const overheadE =
        toNum(pbRaw.lifecycle_overhead_j) ??
        (coldE !== null || teardownE !== null ? (coldE ?? 0) + (teardownE ?? 0) : null);
      const margE =
        toNum(pbRaw.marginal_inference_energy_j) ??
        (prefillE !== null || decodeE !== null ? (prefillE ?? 0) + (decodeE ?? 0) : null);

      pbRaw.cold_load_energy_j = coldE;
      pbRaw.warm_up_energy_j = warmE;
      pbRaw.prefill_energy_j = prefillE;
      pbRaw.decode_energy_j = decodeE;
      pbRaw.teardown_energy_j = teardownE;
      pbRaw.prefill_j_per_input_token = preJTok;
      pbRaw.decode_j_per_output_token = decJTok;
      pbRaw.lifecycle_overhead_j = overheadE;
      pbRaw.marginal_inference_energy_j = margE;

      if (prefillE !== null) {
        byModelPrefill.set(modelName, [...(byModelPrefill.get(modelName) || []), prefillE]);
      }
      if (decodeE !== null) {
        byModelDecode.set(modelName, [...(byModelDecode.get(modelName) || []), decodeE]);
      }
      if (preJTok !== null) {
        byModelPrefillJTok.set(modelName, [...(byModelPrefillJTok.get(modelName) || []), preJTok]);
      }
      if (decJTok !== null) {
        byModelDecodeJTok.set(modelName, [...(byModelDecodeJTok.get(modelName) || []), decJTok]);
      }

      const base = (fp.baseline && typeof fp.baseline === 'object' ? fp.baseline : {}) as Record<string, unknown>;
      const stability = String(base.stability || '').toLowerCase();
      const hasInvalidSeg = segs.some(
        (s) => String(s.quality?.raw_status || '').toUpperCase() === 'INVALID'
      );
      const allValidSegs =
        segs.length > 0 &&
        segs.every((s) => String(s.quality?.raw_status || '').toUpperCase() === 'VALID');
      const rawStatus =
        stability === 'unstable' || hasInvalidSeg
          ? 'INVALID'
          : allValidSegs
            ? 'VALID'
            : 'INCONCLUSIVE';
      const verdict = rawStatus === 'VALID' ? 'valid' : rawStatus === 'INVALID' ? 'invalid' : 'uncertain';

      convertedRuns.push({
        timestamp_utc: typeof fp.recorded_at_utc === 'string' ? fp.recorded_at_utc : undefined,
        environment_profile: envProfile,
        experiment_phase: 'phase2_5phase',
        baseline_protocol: 'baseline-v2',
        target_id: `local:${modelName}`,
        target_type: 'local_ollama',
        model_name: modelName,
        prompt_id: 'phase2_lifecycle_5phase',
        task_class: 'phase2_lifecycle',
        replicate: toNum(fp.replicate) ?? undefined,
        status: 'ok',
        latency_s: toNum(pbRaw.total_duration_s),
        prompt_tokens: pTok,
        completion_tokens: cTok,
        energy_method: String(fp.energy_method || sp.method || 'unknown'),
        energy_domain: String(fp.energy_domain || sp.domain || 'unknown'),
        energy_kind: 'measured',
        gross_energy_j: toNum(pbRaw.total_gross_energy_j),
        baseline_power_w: toNum(base.power_w),
        baseline_pre_cv_pct: toNum(base.pre_cv_pct),
        baseline_post_cv_pct: toNum(base.post_cv_pct),
        baseline_drift_pct: toNum(base.drift_pct),
        baseline_stability: stability || undefined,
        baseline_energy_j: toNum(pbRaw.total_baseline_energy_j),
        net_or_modelled_energy_j: toNum(pbRaw.total_incremental_energy_j),
        cold_load_energy_j: coldE,
        warm_up_energy_j: warmE,
        prefill_energy_j: prefillE,
        decode_energy_j: decodeE,
        teardown_energy_j: teardownE,
        prefill_j_per_input_token: preJTok,
        decode_j_per_output_token: decJTok,
        lifecycle_overhead_j: overheadE,
        marginal_inference_energy_j: margE,
        conservation_verified:
          typeof pbRaw.conservation_verified === 'boolean' ? pbRaw.conservation_verified : null,
        conservation_residual_j: toNum(pbRaw.conservation_residual_j),
        phase_breakdown: pbRaw,
        quality_verdict: verdict,
        quality_raw_status: rawStatus
      });
    }

    const phaseProfiles: CampaignPhaseProfile[] = bursts.map((b) => {
      const modelName = String(b.model_name || 'unknown');
      const coldObj = (b.cold_load && typeof b.cold_load === 'object' ? b.cold_load : {}) as Record<string, unknown>;
      const warmObj = (b.warm_up && typeof b.warm_up === 'object' ? b.warm_up : {}) as Record<string, unknown>;
      const tearObj = (b.teardown && typeof b.teardown === 'object' ? b.teardown : {}) as Record<string, unknown>;
      const baseObj = (b.baseline && typeof b.baseline === 'object' ? b.baseline : {}) as Record<string, unknown>;
      const curveObj = (
        b.predicted_amortization_curve_j && typeof b.predicted_amortization_curve_j === 'object'
          ? b.predicted_amortization_curve_j
          : {}
      ) as Record<string, number | null>;

      return {
        recorded_at_utc: typeof b.recorded_at_utc === 'string' ? b.recorded_at_utc : undefined,
        environment_profile: envProfile,
        model_name: modelName,
        baseline_protocol: 'baseline-v2',
        prompt_id: `amortization_burst_n${b.burst_n ?? 10}`,
        energy_method: String(b.energy_method || sp.method || 'unknown'),
        energy_domain: String(b.energy_domain || sp.domain || 'unknown'),
        baseline_power_w: toNum(baseObj.power_w),
        amortization_curve: curveObj,
        phase_breakdown: {
          schema_version: 'casualwatt.phase-breakdown/1',
          cold_load_energy_j: toNum(coldObj.incremental_energy_j) ?? toNum(coldObj.gross_energy_j),
          warm_up_energy_j: toNum(warmObj.incremental_energy_j) ?? toNum(warmObj.gross_energy_j),
          prefill_energy_j: meanOf(byModelPrefill.get(modelName) || []),
          decode_energy_j: meanOf(byModelDecode.get(modelName) || []),
          teardown_energy_j: toNum(tearObj.incremental_energy_j) ?? toNum(tearObj.gross_energy_j),
          prefill_j_per_input_token: meanOf(byModelPrefillJTok.get(modelName) || []),
          decode_j_per_output_token: meanOf(byModelDecodeJTok.get(modelName) || []),
          lifecycle_overhead_j: toNum(b.lifecycle_overhead_inc_j),
          marginal_inference_energy_j: toNum(b.marginal_req_mean_inc_j),
          conservation_verified:
            typeof b.conservation_verified === 'boolean' ? b.conservation_verified : null,
          conservation_residual_j: toNum(b.conservation_residual_j)
        }
      };
    });

    return {
      id: baseId,
      fileName,
      schema_version: typeof parsed.schema_version === 'string' ? parsed.schema_version : 'casualwatt.phase2-lifecycle/1.0',
      saved_at_utc: typeof parsed.finished_at_utc === 'string' ? parsed.finished_at_utc : undefined,
      environment_profile: envProfile,
      metadata: {
        started_at_utc: typeof parsed.started_at_utc === 'string' ? parsed.started_at_utc : undefined,
        finished_at_utc: typeof parsed.finished_at_utc === 'string' ? parsed.finished_at_utc : undefined,
        environment_profile: envProfile,
        host: {
          system: typeof host.system === 'string' ? host.system : undefined,
          release: typeof host.release === 'string' ? host.release : undefined,
          machine: typeof host.machine === 'string' ? host.machine : undefined,
          processor: typeof host.processor === 'string' ? host.processor : undefined
        },
        sensor_probe: {
          primary_available: typeof sp.available === 'boolean' ? sp.available : undefined,
          primary_method: typeof sp.method === 'string' ? sp.method : undefined,
          primary_domain: typeof sp.domain === 'string' ? sp.domain : undefined
        },
        quiescence_check: {
          quiet_ready: typeof qc.quiet_ready === 'boolean' ? qc.quiet_ready : undefined
        }
      },
      runs: convertedRuns,
      phase_profiles: phaseProfiles,
      baseline_comparison: []
    };
  }

  // Helpful error if user uploaded a pre-generated summary report (*_report.json)
  if (
    Array.isArray(parsed.partitioned_summaries) ||
    String(parsed.schema_version || '').includes('thesis-report')
  ) {
    throw new Error(
      isIt
        ? `${fileName} è un report già aggregato (privo di "runs[]"): carica invece il file grezzo di campagna (es. thesis_benchmark_...json senza "_report") oppure un file Fase 2 (phase2_*.json).`
        : `${fileName} is an already-aggregated summary report (missing "runs[]"): please upload the raw campaign JSON (without "_report") or a Phase 2 file (phase2_*.json).`
    );
  }

  throw new Error(
    isIt
      ? `${fileName}: campo "runs[]" mancante (carica un JSON di campagna thesis_benchmark_*.json o Fase 2 phase2_*.json).`
      : `${fileName}: missing "runs[]" or "five_phase_runs[]" array.`
  );
}

export function extractAllPhaseSegments(campaigns: LoadedThesisCampaign[]): PhaseSegmentCsvRow[] {
  const rows: PhaseSegmentCsvRow[] = [];

  const pushBreakdown = (
    bd: CampaignPhaseBreakdown | null | undefined,
    ctx: {
      campaignStamp: string;
      environmentProfile: string;
      sourceType: 'phase_profile' | 'measured_run';
      modelName: string;
      baselineProtocol: string;
      promptId: string;
      replicate: number | string;
      energyMethod: string;
      energyDomain: string;
    }
  ) => {
    if (!bd || !Array.isArray(bd.segments)) return;
    const overhead = toNum(bd.lifecycle_overhead_j);
    const marginal = toNum(bd.marginal_inference_energy_j);
    for (const seg of bd.segments) {
      const reasons = Array.isArray(seg.quality?.reasons) ? seg.quality.reasons.join('; ') : '';
      const effRawStatus = resolveEffectiveSegmentQualityStatus(
        seg as unknown as Record<string, unknown>,
        ctx.energyMethod
      );
      const effVerdict =
        effRawStatus === 'VALID'
          ? 'valid'
          : effRawStatus === 'INVALID'
            ? 'invalid'
            : effRawStatus === 'UNAVAILABLE'
              ? 'unavailable'
              : 'uncertain';
      rows.push({
        campaignStamp: ctx.campaignStamp,
        environmentProfile: ctx.environmentProfile,
        sourceType: ctx.sourceType,
        modelName: ctx.modelName,
        baselineProtocol: ctx.baselineProtocol,
        promptId: ctx.promptId,
        replicate: ctx.replicate,
        energyMethod: ctx.energyMethod,
        energyDomain: ctx.energyDomain,
        phase: String(seg.phase || ''),
        provenance: String(seg.provenance || ''),
        durationS: toNum(seg.duration_s),
        averagePowerW: toNum(seg.average_power_w),
        grossEnergyJ: toNum(seg.gross_energy_j),
        baselineEnergyJ: toNum(seg.baseline_energy_j),
        incrementalEnergyJ: toNum(seg.incremental_energy_j),
        shareGrossPct: toNum(seg.share_of_total_gross_pct),
        shareIncPct: toNum(seg.share_of_total_incremental_pct),
        uncertaintyJ: toNum(seg.uncertainty_j),
        tokens: toNum(seg.tokens),
        joulesPerToken: toNum(seg.joules_per_token),
        grossJoulesPerToken: toNum(seg.gross_joules_per_token),
        ollamaReportedDurationS: toNum(seg.ollama_reported_duration_s),
        minReliableDurationS: toNum(seg.min_reliable_duration_s),
        qualityVerdict: effVerdict,
        qualityRawStatus: effRawStatus,
        qualityReasons: reasons,
        conservationVerified:
          typeof bd.conservation_verified === 'boolean' ? bd.conservation_verified : null,
        conservationResidualJ: toNum(bd.conservation_residual_j),
        lifecycleOverheadJ: overhead,
        marginalInferenceEnergyJ: marginal,
        amortizedN1J: computeAmortizedEnergyJ(overhead, marginal, 1),
        amortizedN10J: computeAmortizedEnergyJ(overhead, marginal, 10),
        amortizedN50J: computeAmortizedEnergyJ(overhead, marginal, 50),
        amortizedN100J: computeAmortizedEnergyJ(overhead, marginal, 100)
      });
    }
  };

  for (const camp of campaigns) {
    const envProfile = inferCampaignEnvironment(camp);
    const stamp = String(camp.metadata?.started_at_utc || camp.saved_at_utc || camp.fileName);
    const defMethod = String(camp.metadata?.sensor_probe?.primary_method || 'unknown');
    const defDomain = String(camp.metadata?.sensor_probe?.primary_domain || 'unknown');

    for (const prof of camp.phase_profiles || []) {
      pushBreakdown(prof.phase_breakdown, {
        campaignStamp: stamp,
        environmentProfile: prof.environment_profile || envProfile,
        sourceType: 'phase_profile',
        modelName: prof.model_name,
        baselineProtocol: prof.baseline_protocol || 'baseline-v2',
        promptId: prof.prompt_id || 'lifecycle_probe',
        replicate: 0,
        energyMethod: prof.energy_method || defMethod,
        energyDomain: prof.energy_domain || defDomain
      });
    }

    for (const run of camp.runs || []) {
      pushBreakdown(run.phase_breakdown, {
        campaignStamp: stamp,
        environmentProfile: run.environment_profile || envProfile,
        sourceType: 'measured_run',
        modelName: String(run.model_name || ''),
        baselineProtocol: String(run.baseline_protocol || ''),
        promptId: String(run.prompt_id || ''),
        replicate: run.replicate ?? '',
        energyMethod: String(run.energy_method || defMethod),
        energyDomain: String(run.energy_domain || defDomain)
      });
    }
  }

  return rows;
}

export function buildMultiEnvThesisReportClient(
  campaigns: LoadedThesisCampaign[],
  lang: 'it' | 'en' = 'it'
): MultiEnvThesisReport {
  const environments: MultiEnvThesisReport['environments'] = [];
  const allRuns: Array<CampaignRunRecord & { environment_profile: string }> = [];
  const allPhaseProfiles: CampaignPhaseProfile[] = [];
  const allBaselineComparisons: Array<Record<string, unknown>> = [];

  for (const camp of campaigns) {
    const envP = inferCampaignEnvironment(camp);
    const host = camp.metadata?.host;
    const probe = camp.metadata?.sensor_probe;
    environments.push({
      id: camp.id,
      fileName: camp.fileName,
      environmentProfile: envP,
      environmentLabel: getEnvironmentLabel(envP, lang),
      hostOs: host ? `${host.system || 'unknown'} ${host.release || ''}`.trim() : 'unknown',
      primaryMethod: String(probe?.primary_method || 'unknown'),
      primaryDomain: String(probe?.primary_domain || 'unknown'),
      quiescenceReady:
        typeof camp.metadata?.quiescence_check?.quiet_ready === 'boolean'
          ? camp.metadata.quiescence_check.quiet_ready
          : null,
      totalRuns: (camp.runs || []).length,
      phaseProfilesCount: (camp.phase_profiles || []).length
    });

    for (const r of camp.runs || []) {
      allRuns.push({
        ...r,
        environment_profile: r.environment_profile || envP
      });
    }

    for (const p of camp.phase_profiles || []) {
      allPhaseProfiles.push({
        ...p,
        environment_profile: p.environment_profile || envP
      });
    }

    for (const bc of camp.baseline_comparison || []) {
      allBaselineComparisons.push({
        ...bc,
        environment_profile: String(bc.environment_profile || envP)
      });
    }
  }

  const groupMap = new Map<string, Array<CampaignRunRecord & { environment_profile: string }>>();
  for (const r of allRuns) {
    const key = [
      r.environment_profile,
      r.target_id || r.model_name || 'unknown',
      r.baseline_protocol || 'unknown',
      r.energy_method || 'unknown',
      r.energy_domain || 'unknown'
    ].join('||');
    const bucket = groupMap.get(key) || [];
    bucket.push(r);
    groupMap.set(key, bucket);
  }

  const partitionedSummaries: PartitionedSummaryRow[] = [];
  for (const rows of groupMap.values()) {
    const first = rows[0];
    const okRows = rows.filter((r) => r.status === 'ok');
    const verifiable = okRows.filter((r) => typeof r.auto_correct === 'boolean');
    const correct = verifiable.filter((r) => r.auto_correct === true);
    const accPct = verifiable.length > 0 ? (100 * correct.length) / verifiable.length : null;
    const wilson = computeWilsonCi95Pct(correct.length, verifiable.length);

    const validCount = okRows.filter((r) => resolveEffectiveRunQualityStatus(r) === 'VALID').length;
    const latencies = okRows.map((r) => toNum(r.latency_s)).filter((x): x is number => x !== null);
    const baseW = okRows.map((r) => toNum(r.baseline_power_w)).filter((x): x is number => x !== null);
    const preCv = okRows.map((r) => toNum(r.baseline_pre_cv_pct)).filter((x): x is number => x !== null);
    const drift = okRows.map((r) => toNum(r.baseline_drift_pct)).filter((x): x is number => x !== null);
    const grossJ = okRows.map((r) => toNum(r.gross_energy_j)).filter((x): x is number => x !== null);
    const netJ = okRows.map((r) => toNum(r.net_or_modelled_energy_j)).filter((x): x is number => x !== null);
    const uncJ = okRows.map((r) => toNum(r.uncertainty_j)).filter((x): x is number => x !== null);
    const prefillJ: number[] = [];
    const decodeJ: number[] = [];
    for (const r of okRows) {
      let pf = toNum(r.prefill_energy_j);
      let dc = toNum(r.decode_energy_j);
      if ((pf === null || dc === null) && r.phase_breakdown) {
        const normBd = normalizeBridgePhaseBreakdown(r.phase_breakdown as Record<string, unknown>);
        if (pf === null && normBd?.prefillEnergyJ !== null && normBd?.prefillEnergyJ !== undefined) {
          pf = normBd.prefillEnergyJ;
        }
        if (dc === null && normBd?.decodeEnergyJ !== null && normBd?.decodeEnergyJ !== undefined) {
          dc = normBd.decodeEnergyJ;
        }
      }
      if (pf !== null) prefillJ.push(pf);
      if (dc !== null) decodeJ.push(dc);
    }
    const consFlags = okRows
      .map((r) => r.conservation_verified)
      .filter((x): x is boolean => typeof x === 'boolean');

    const ePerTok: number[] = [];
    for (const r of okRows) {
      const tok = toNum(r.completion_tokens);
      const e = toNum(r.net_or_modelled_energy_j) ?? toNum(r.gross_energy_j);
      if (tok && tok > 0 && e !== null) ePerTok.push(e / tok);
    }

    const verifEnergy = verifiable
      .map((r) => toNum(r.net_or_modelled_energy_j) ?? toNum(r.gross_energy_j))
      .filter((x): x is number => x !== null);
    const ecpcJ =
      verifEnergy.length > 0 && correct.length > 0
        ? verifEnergy.reduce((a, b) => a + b, 0) / correct.length
        : null;

    partitionedSummaries.push({
      environmentProfile: first.environment_profile,
      environmentLabel: getEnvironmentLabel(first.environment_profile, lang),
      targetId: String(first.target_id || first.model_name || 'unknown'),
      modelName: String(first.model_name || first.target_id || 'unknown'),
      baselineProtocol: String(first.baseline_protocol || 'unknown'),
      energyMethod: String(first.energy_method || 'unknown'),
      energyDomain: String(first.energy_domain || 'unknown'),
      totalRuns: rows.length,
      okRuns: okRows.length,
      validRuns: validCount,
      validRatePct: okRows.length > 0 ? (100 * validCount) / okRows.length : null,
      verifiableRuns: verifiable.length,
      correctRuns: correct.length,
      accuracyPct: accPct,
      wilsonLowPct: wilson ? wilson[0] : null,
      wilsonHighPct: wilson ? wilson[1] : null,
      latencyMeanS: meanOf(latencies),
      baselinePowerMeanW: meanOf(baseW),
      baselinePreCvMeanPct: meanOf(preCv),
      baselineDriftMeanPct: meanOf(drift),
      grossEnergyMeanJ: meanOf(grossJ),
      netEnergyMeanJ: meanOf(netJ),
      uncertaintyMeanJ: meanOf(uncJ),
      energyPerTokenMeanJ: meanOf(ePerTok),
      ecpcJ,
      prefillEnergyMeanJ: meanOf(prefillJ),
      decodeEnergyMeanJ: meanOf(decodeJ),
      conservationAllVerified: consFlags.length > 0 ? consFlags.every(Boolean) : null
    });
  }

  // Same-silicon EMI vs RAPL cross-validation
  const emiMap = new Map<string, PartitionedSummaryRow>();
  const raplMap = new Map<string, PartitionedSummaryRow>();
  for (const s of partitionedSummaries) {
    const key = `${s.modelName}||${s.baselineProtocol}`;
    if (s.environmentProfile === 'windows_cpu_emi') emiMap.set(key, s);
    if (s.environmentProfile === 'linux_live_cpu_rapl') raplMap.set(key, s);
  }
  const emiVsRaplCrossValidation: EmiVsRaplCrossValRow[] = [];
  const deltaPct = (a: number | null, b: number | null): number | null => {
    if (a === null || b === null || Math.abs(b) < 1e-12) return null;
    return ((a - b) / Math.abs(b)) * 100;
  };
  for (const [key, e] of emiMap.entries()) {
    const r = raplMap.get(key);
    if (!r) continue;
    emiVsRaplCrossValidation.push({
      modelName: e.modelName,
      baselineProtocol: e.baselineProtocol,
      emiBaselineW: e.baselinePowerMeanW,
      raplBaselineW: r.baselinePowerMeanW,
      baselineDeltaPct: deltaPct(e.baselinePowerMeanW, r.baselinePowerMeanW),
      emiNetJ: e.netEnergyMeanJ,
      raplNetJ: r.netEnergyMeanJ,
      netDeltaJ: e.netEnergyMeanJ !== null && r.netEnergyMeanJ !== null ? e.netEnergyMeanJ - r.netEnergyMeanJ : null,
      netDeltaPct: deltaPct(e.netEnergyMeanJ, r.netEnergyMeanJ),
      emiGrossJ: e.grossEnergyMeanJ,
      raplGrossJ: r.grossEnergyMeanJ,
      grossDeltaPct: deltaPct(e.grossEnergyMeanJ, r.grossEnergyMeanJ),
      emiDriftPct: e.baselineDriftMeanPct,
      raplDriftPct: r.baselineDriftMeanPct,
      emiValidRatePct: e.validRatePct,
      raplValidRatePct: r.validRatePct
    });
  }

  // Strictly domain-partitioned Pareto frontiers
  const paretoBuckets = new Map<string, PartitionedSummaryRow[]>();
  for (const s of partitionedSummaries) {
    const pk = `${s.environmentProfile}|${s.energyMethod}|${s.energyDomain}|${s.baselineProtocol}`;
    const list = paretoBuckets.get(pk) || [];
    list.push(s);
    paretoBuckets.set(pk, list);
  }
  const paretoByPartition: ParetoPartitionGroup[] = [];
  for (const [pk, list] of paretoBuckets.entries()) {
    const valid = list.filter((x) => x.accuracyPct !== null && x.ecpcJ !== null && x.ecpcJ > 0);
    if (valid.length === 0) continue;
    const pts: ParetoPartitionPoint[] = valid.map((c) => {
      const domBy = valid
        .filter(
          (o) =>
            o.targetId !== c.targetId &&
            (o.accuracyPct as number) >= (c.accuracyPct as number) &&
            (o.ecpcJ as number) <= (c.ecpcJ as number) &&
            ((o.accuracyPct as number) > (c.accuracyPct as number) ||
              (o.ecpcJ as number) < (c.ecpcJ as number))
        )
        .map((o) => o.modelName);
      return {
        modelName: c.modelName,
        targetId: c.targetId,
        accuracyPct: c.accuracyPct as number,
        wilsonLowPct: c.wilsonLowPct,
        wilsonHighPct: c.wilsonHighPct,
        ecpcJ: c.ecpcJ as number,
        isParetoOptimal: domBy.length === 0,
        dominatedBy: domBy
      };
    });
    pts.sort((a, b) => a.ecpcJ - b.ecpcJ);
    paretoByPartition.push({
      partitionId: pk,
      environmentProfile: valid[0].environmentProfile,
      environmentLabel: valid[0].environmentLabel,
      energyMethod: valid[0].energyMethod,
      energyDomain: valid[0].energyDomain,
      baselineProtocol: valid[0].baselineProtocol,
      candidates: pts
    });
  }

  const phaseSegments = extractAllPhaseSegments(campaigns);
  const allConsFlags = phaseSegments
    .map((s) => s.conservationVerified)
    .filter((x): x is boolean => typeof x === 'boolean');

  return {
    generatedAtUtc: new Date().toISOString(),
    environments,
    partitionedSummaries,
    emiVsRaplCrossValidation,
    baselineComparisons: allBaselineComparisons,
    phaseProfiles: allPhaseProfiles,
    phaseSegments,
    paretoByPartition,
    totalRuns: allRuns.length,
    totalPhaseSegments: phaseSegments.length,
    allConservationVerified: allConsFlags.length > 0 ? allConsFlags.every(Boolean) : null
  };
}

// ============================================================================
// 3-ENVIRONMENT HEADLESS LAUNCHER GENERATORS (.ps1, .sh, Colab .py)
// ============================================================================

export function generateWindowsPowerShellLauncher(cfg: ThesisCampaignConfig): string {
  const modelsArg = cfg.models.join(',');
  const phaseFlag = cfg.enablePhases ? `--enable-phases --teardown-tail ${cfg.teardownTailS}` : '--no-phases';
  const thinkFlag = cfg.noThink ? '--no-think' : '';
  return [
    '# ============================================================================',
    '# CasualWatt — Launcher Headless Quiet-Lab per Windows 11 (CPU Windows EMI)',
    '# Esegui in PowerShell come Amministratore con browser e app chiuse',
    '# ============================================================================',
    '$ErrorActionPreference = "Stop"',
    `$env:PYTHONPATH = "casualwatt_core/src"`,
    `$env:OLLAMA_HOST = "${cfg.ollamaHost}"`,
    '',
    'Write-Host "=== 1. Verifica Sensori Windows EMI e Quiescenza OS ===" -ForegroundColor Cyan',
    'python -m casualwatt.cli probe',
    'python -m casualwatt.cli baseline-check --mode quiet_lab',
    '',
    'Write-Host "=== 2. Avvio Campagna Sperimentale MAEF + Scomposizione 5-Fasi ===" -ForegroundColor Green',
    `python casualwatt_core/scripts/run_thesis_benchmark.py \``,
    `  --environment-profile windows_cpu_emi \``,
    `  --only-local \``,
    `  --suite ${cfg.suite} \``,
    `  --local-models "${modelsArg}" \``,
    `  --runs ${cfg.replicates} \``,
    `  --warmup ${cfg.warmup} \``,
    `  --baseline-mode ${cfg.baselineMode} \``,
    `  --baseline-min-duration ${cfg.baselineMinDurationS} \``,
    `  --baseline-post-cooldown ${cfg.baselinePostCooldownS} \``,
    `  --cooldown ${cfg.cooldownS} \``,
    `  --phase-cooldown ${cfg.phaseCooldownS} \``,
    `  ${phaseFlag} ${thinkFlag} \``.trimEnd(),
    `  --output-dir "${cfg.outputDir}"`,
    '',
    `Write-Host "=== Campagna completata! Carica il JSON in '${cfg.outputDir}' nella vista Campagne e Report ===" -ForegroundColor Green`
  ].join('\n');
}

export function generateLinuxLiveBashLauncher(cfg: ThesisCampaignConfig): string {
  const modelsArg = cfg.models.join(',');
  const phaseFlag = cfg.enablePhases ? `--enable-phases --teardown-tail ${cfg.teardownTailS}` : '--no-phases';
  const thinkFlag = cfg.noThink ? '--no-think' : '';
  return [
    '#!/usr/bin/env bash',
    '# ============================================================================',
    '# CasualWatt — Launcher Headless per Linux Live USB (CPU Linux RAPL)',
    '# Stesso PC fisico di Windows 11 per cross-validazione diretta EMI vs RAPL',
    '# ============================================================================',
    'set -euo pipefail',
    '',
    `export PYTHONPATH="casualwatt_core/src"`,
    `export OLLAMA_HOST="${cfg.ollamaHost}"`,
    `OUTPUT_DIR="${cfg.outputDir}"`,
    '',
    'echo "=== 1. Verifica cartella persistente (fondamentale su Live USB!) ==="',
    'mkdir -p "$OUTPUT_DIR"',
    '',
    'echo "=== 2. Abilitazione lettura contatori hardware Linux powercap RAPL ==="',
    'if [ -d /sys/class/powercap ]; then',
    '  sudo chmod -R a+r /sys/class/powercap/intel-rapl* 2>/dev/null || true',
    'fi',
    'python3 -m casualwatt.cli probe',
    'python3 -m casualwatt.cli baseline-check --mode quiet_lab || true',
    '',
    'echo "=== 3. Avvio Campagna Sperimentale MAEF + Scomposizione 5-Fasi ==="',
    'python3 casualwatt_core/scripts/run_thesis_benchmark.py \\',
    '  --environment-profile linux_live_cpu_rapl \\',
    '  --only-local \\',
    `  --suite ${cfg.suite} \\`,
    `  --local-models "${modelsArg}" \\`,
    `  --runs ${cfg.replicates} \\`,
    `  --warmup ${cfg.warmup} \\`,
    `  --baseline-mode ${cfg.baselineMode} \\`,
    `  --baseline-min-duration ${cfg.baselineMinDurationS} \\`,
    `  --baseline-post-cooldown ${cfg.baselinePostCooldownS} \\`,
    `  --cooldown ${cfg.cooldownS} \\`,
    `  --phase-cooldown ${cfg.phaseCooldownS} \\`,
    `  ${phaseFlag} ${thinkFlag} \\`.trimEnd(),
    '  --output-dir "$OUTPUT_DIR"',
    '',
    'echo "=== Completato! Verifica che i file siano sulla partizione/USB persistente: $OUTPUT_DIR ==="'
  ].join('\n');
}

export function generateColabPythonLauncher(cfg: ThesisCampaignConfig): string {
  const modelsListPy = JSON.stringify(cfg.models);
  const modelsArg = cfg.models.join(',');
  const phaseFlag = cfg.enablePhases ? `--enable-phases --teardown-tail ${cfg.teardownTailS}` : '--no-phases';
  const thinkFlag = cfg.noThink ? '--no-think' : '';
  return [
    '# ============================================================================',
    '# CasualWatt — Cella Pronta per Google Colab GPU NVIDIA T4 (NVML)',
    '# Esegue la suite MAEF + 5-fasi con rilevamento automatico GPU NVML',
    '# ============================================================================',
    'import os, shutil, subprocess, time, glob, urllib.request',
    '',
    '# 0. Individua la cartella casualwatt_core (anche senza %cd manuale)',
    'if not os.path.exists("casualwatt_core/scripts/run_thesis_benchmark.py"):',
    '    matches = sorted(glob.glob("/content/**/casualwatt_core/scripts/run_thesis_benchmark.py", recursive=True))',
    '    if not matches:',
    '        raise FileNotFoundError("Cartella casualwatt_core non trovata. Clona il repo GitHub o carica casualwatt_core.zip in /content.")',
    '    os.chdir(os.path.dirname(os.path.dirname(os.path.dirname(matches[0]))))',
    'print("Working dir:", os.getcwd())',
    '',
    '# 1. Verifica GPU NVIDIA T4 e installa dipendenze NVML/psutil',
    'subprocess.run(["nvidia-smi"], check=True)',
    'subprocess.run(["pip", "install", "-q", "nvidia-ml-py", "psutil"], check=True)',
    '',
    '# 2. Installa/avvia Ollama solo se non già attivo (rieseguibile senza errori)',
    'def _ollama_alive():',
    '    try:',
    '        with urllib.request.urlopen("http://127.0.0.1:11434/api/tags", timeout=2) as r:',
    '            return r.status == 200',
    '    except Exception:',
    '        return False',
    '',
    'if not shutil.which("ollama"):',
    '    subprocess.run("curl -fsSL https://ollama.com/install.sh | sh", shell=True, check=True)',
    'if not _ollama_alive():',
    '    subprocess.Popen(["ollama", "serve"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)',
    '    for _ in range(20):',
    '        if _ollama_alive():',
    '            break',
    '        time.sleep(1)',
    '',
    `MODELS = ${modelsListPy}`,
    'for m in MODELS:',
    '    print(f"Pulling {m}...")',
    '    subprocess.run(["ollama", "pull", m], check=True)',
    '',
    '# 3. Esegui benchmark CasualWatt (GPU NVML su Colab)',
    'env = os.environ.copy()',
    'env["PYTHONPATH"] = os.path.abspath("casualwatt_core/src")',
    `OUTPUT_DIR = "${cfg.outputDir}"`,
    'os.makedirs(OUTPUT_DIR, exist_ok=True)',
    '',
    'cmd = [',
    '    "python3", "casualwatt_core/scripts/run_thesis_benchmark.py",',
    '    "--environment-profile", "colab_gpu_nvml",',
    '    "--only-local",',
    `    "--suite", "${cfg.suite}",`,
    `    "--local-models", "${modelsArg}",`,
    `    "--runs", "${cfg.replicates}",`,
    `    "--warmup", "${cfg.warmup}",`,
    `    "--baseline-mode", "${cfg.baselineMode}",`,
    `    "--baseline-min-duration", "${cfg.baselineMinDurationS}",`,
    `    "--baseline-post-cooldown", "${cfg.baselinePostCooldownS}",`,
    `    "--cooldown", "${cfg.cooldownS}",`,
    `    "--phase-cooldown", "${cfg.phaseCooldownS}",`,
    ...phaseFlag.split(' ').map((tok) => `    "${tok}",`),
    ...(thinkFlag ? [`    "${thinkFlag}",`] : []),
    '    "--output-dir", OUTPUT_DIR,',
    ']',
    'subprocess.run(cmd, env=env, check=True)',
    '',
    '# 4. Scarica automaticamente JSON completo e CSV segmenti 5-fasi da Colab',
    'try:',
    '    from google.colab import files',
    '    for path in sorted(glob.glob(f"{OUTPUT_DIR}/thesis_benchmark_*.json") + glob.glob(f"{OUTPUT_DIR}/*_phases.csv")):',
    '        files.download(path)',
    'except ImportError:',
    '    print("Output salvati in:", OUTPUT_DIR)'
  ].join('\n');
}

// ============================================================================
// LOSSLESS EXPORTERS (LaTeX booktabs, Markdown, HTML, Runs CSV, Phases CSV)
// ============================================================================

function fmt(val: number | null | undefined, digits = 3, suffix = ''): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'n/a';
  return `${val.toFixed(digits)}${suffix}`;
}

function escapeLatex(s: unknown): string {
  return String(s ?? '')
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/&/g, '\\&')
    .replace(/%/g, '\\%')
    .replace(/\$/g, '\\$')
    .replace(/#/g, '\\#')
    .replace(/_/g, '\\_')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/~/g, '\\textasciitilde{}')
    .replace(/\^/g, '\\textasciicircum{}');
}

function escapeHtml(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeCsvCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  const s = String(val);
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function exportThesisLatexClient(report: MultiEnvThesisReport): string {
  const lines: string[] = [
    '% Generato da CasualWatt — Campagne e Report Multi-Ambiente',
    '% Richiede: \\usepackage{booktabs}',
    '% Nota metrologica: i contatori hardware interni (EMI/RAPL/NVML) sono privi di taratura ISO/GUM k=1;',
    '% la validita operativa (Measured / Valid) verifica CV <= 10%, Deriva <= 15% ed E_inc >= 0.',
    '',
    '\\begin{table}[htbp]',
    '\\centering',
    '\\caption{Riepilogo sperimentale multi-ambiente partizionato per dominio fisico (Windows 11 EMI, Linux Live RAPL, Colab T4 NVML).}',
    '\\label{tab:casualwatt_multi_env}',
    '\\resizebox{\\textwidth}{!}{%',
    '\\begin{tabular}{lllrrrrrr}',
    '\\toprule',
    'Ambiente & Modello & Baseline & Acc. \\% (IC 95\\%) & Lat. (s) & $E_{\\text{gross}}$ (J) & $E_{\\text{inc}} \\pm u$ (J) & ECPC (J) & Valid \\% \\\\',
    '\\midrule'
  ];

  for (const s of report.partitionedSummaries) {
    const ci =
      s.accuracyPct !== null
        ? `${fmt(s.accuracyPct, 1)} [${fmt(s.wilsonLowPct, 1)}, ${fmt(s.wilsonHighPct, 1)}]`
        : 'n/a';
    const netStr =
      s.uncertaintyMeanJ !== null
        ? `$${fmt(s.netEnergyMeanJ, 3)} \\pm ${fmt(s.uncertaintyMeanJ, 3)}$`
        : fmt(s.netEnergyMeanJ, 3);
    lines.push(
      `${escapeLatex(s.environmentLabel)} & \\texttt{${escapeLatex(s.modelName)}} & \\texttt{${escapeLatex(s.baselineProtocol)}} & ${ci} & ${fmt(s.latencyMeanS, 2)} & ${fmt(s.grossEnergyMeanJ, 3)} & ${netStr} & ${fmt(s.ecpcJ, 3)} & ${fmt(s.validRatePct, 1)} \\\\`
    );
  }
  lines.push('\\bottomrule', '\\end{tabular}%', '}', '\\end{table}', '');

  if (report.emiVsRaplCrossValidation.length > 0) {
    lines.push(
      '\\begin{table}[htbp]',
      '\\centering',
      '\\caption{Cross-validazione sullo stesso hardware CPU: Windows 11 EMI contro Linux Live USB RAPL.}',
      '\\label{tab:casualwatt_emi_vs_rapl}',
      '\\resizebox{\\textwidth}{!}{%',
      '\\begin{tabular}{llrrrrrr}',
      '\\toprule',
      'Modello & Baseline & $P_{\\text{base}}$ EMI (W) & $P_{\\text{base}}$ RAPL (W) & $\\Delta P_{\\text{base}}$ (\\%) & $E_{\\text{inc}}$ EMI (J) & $E_{\\text{inc}}$ RAPL (J) & $\\Delta E_{\\text{inc}}$ (\\%) \\\\',
      '\\midrule'
    );
    for (const r of report.emiVsRaplCrossValidation) {
      lines.push(
        `\\texttt{${escapeLatex(r.modelName)}} & \\texttt{${escapeLatex(r.baselineProtocol)}} & ${fmt(r.emiBaselineW, 2)} & ${fmt(r.raplBaselineW, 2)} & ${fmt(r.baselineDeltaPct, 2)} & ${fmt(r.emiNetJ, 3)} & ${fmt(r.raplNetJ, 3)} & ${fmt(r.netDeltaPct, 2)} \\\\`
      );
    }
    lines.push('\\bottomrule', '\\end{tabular}%', '}', '\\end{table}', '');
  }

  if (report.phaseProfiles.length > 0) {
    lines.push(
      '\\begin{table}[htbp]',
      '\\centering',
      '\\caption{Decomposizione energetica in 5 fasi del ciclo di vita, residuo telescopico $\\Delta_{\\text{tel}}$ e costo ammortizzato $E_{\\text{eff}}(N)$.}',
      '\\label{tab:casualwatt_phase_breakdown}',
      '\\resizebox{\\textwidth}{!}{%',
      '\\begin{tabular}{llrrrrrrrrrr}',
      '\\toprule',
      'Ambiente & Modello & Cold (J) & Warm (J) & Prefill (J) & Decode (J) & Tear. (J) & Pref. J/tok & Dec. J/tok & $\\Delta_{\\text{tel}}$ (J) & $E_{\\text{eff}}(1)$ & $E_{\\text{eff}}(100)$ \\\\',
      '\\midrule'
    );
    for (const p of report.phaseProfiles) {
      const bd = p.phase_breakdown;
      const e1 = computeAmortizedEnergyJ(bd.lifecycle_overhead_j, bd.marginal_inference_energy_j, 1);
      const e100 = computeAmortizedEnergyJ(bd.lifecycle_overhead_j, bd.marginal_inference_energy_j, 100);
      const resStr =
        typeof bd.conservation_residual_j === 'number' ? bd.conservation_residual_j.toExponential(1) : 'n/a';
      lines.push(
        `${escapeLatex(getEnvironmentLabel(p.environment_profile))} & \\texttt{${escapeLatex(p.model_name)}} & ${fmt(bd.cold_load_energy_j, 3)} & ${fmt(bd.warm_up_energy_j, 3)} & ${fmt(bd.prefill_energy_j, 3)} & ${fmt(bd.decode_energy_j, 3)} & ${fmt(bd.teardown_energy_j, 3)} & ${fmt(bd.prefill_j_per_input_token, 5)} & ${fmt(bd.decode_j_per_output_token, 5)} & ${resStr} & ${fmt(e1, 3)} & ${fmt(e100, 3)} \\\\`
      );
    }
    lines.push('\\bottomrule', '\\end{tabular}%', '}', '\\end{table}', '');
  }

  return lines.join('\n');
}

export function exportThesisMarkdownClient(report: MultiEnvThesisReport): string {
  const lines: string[] = [
    '# Report Sperimentale Multi-Ambiente — CasualWatt',
    '',
    `- **Generato (UTC)**: \`${report.generatedAtUtc}\``,
    `- **Ambienti caricati**: \`${report.environments.length}\` | **Repliche totali**: \`${report.totalRuns}\` | **Segmenti 5-fasi**: \`${report.totalPhaseSegments}\``,
    '',
    '> **Nota metrologica sui sensori interni (EMI / RAPL / NVML):** i contatori di sistema non dispongono di certificazione ISO/GUM $k=1$; lo stato **Measured / Valid** (`VALID`) attesta la stabilità operativa ($\\text{CV} \\le 10\\%$, $\\text{Deriva} \\le 15\\%$, $E_{\\text{inc}} \\ge 0$).',
    '',
    '## 1. Riepilogo Energetico e Accuratezza (Partizionato per Dominio)',
    '',
    '| Ambiente | Modello | Baseline | Acc. % (Wilson 95%) | Lat. (s) | Gross (J) | Net (J) ± u | J/tok | ECPC (J) | Valid % |',
    '|---|---|---|---:|---:|---:|---:|---:|---:|---:|'
  ];

  for (const s of report.partitionedSummaries) {
    const ci =
      s.accuracyPct !== null
        ? `${fmt(s.accuracyPct, 1)}% [${fmt(s.wilsonLowPct, 1)}, ${fmt(s.wilsonHighPct, 1)}]`
        : 'n/a';
    const netStr =
      s.uncertaintyMeanJ !== null ? `${fmt(s.netEnergyMeanJ, 3)} ± ${fmt(s.uncertaintyMeanJ, 3)}` : fmt(s.netEnergyMeanJ, 3);
    lines.push(
      `| ${s.environmentLabel} | \`${s.modelName}\` | \`${s.baselineProtocol}\` | ${ci} | ${fmt(s.latencyMeanS, 2)} | ${fmt(s.grossEnergyMeanJ, 3)} | ${netStr} | ${fmt(s.energyPerTokenMeanJ, 4)} | ${fmt(s.ecpcJ, 3)} | ${fmt(s.validRatePct, 1)}% |`
    );
  }

  if (report.emiVsRaplCrossValidation.length > 0) {
    lines.push(
      '',
      '## 2. Cross-Validazione Stesso Silicio: Windows 11 EMI vs Linux Live RAPL',
      '',
      '| Modello | Baseline | P_base EMI (W) | P_base RAPL (W) | Δ P_base (%) | E_inc EMI (J) | E_inc RAPL (J) | Δ E_inc (%) |',
      '|---|---|---:|---:|---:|---:|---:|---:|'
    );
    for (const r of report.emiVsRaplCrossValidation) {
      lines.push(
        `| \`${r.modelName}\` | \`${r.baselineProtocol}\` | ${fmt(r.emiBaselineW, 2)} | ${fmt(r.raplBaselineW, 2)} | ${fmt(r.baselineDeltaPct, 2, '%')} | ${fmt(r.emiNetJ, 3)} | ${fmt(r.raplNetJ, 3)} | ${fmt(r.netDeltaPct, 2, '%')} |`
      );
    }
  }

  if (report.phaseProfiles.length > 0) {
    lines.push(
      '',
      '## 3. Decomposizione Energetica 5-Fasi e Ammortamento E_eff(N)',
      '',
      '| Ambiente | Modello | Cold (J) | Warm (J) | Prefill (J) | Decode (J) | Teardown (J) | Prefill J/tok | Decode J/tok | Residuo Tel. (J) | E_eff(1) | E_eff(10) | E_eff(100) |',
      '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|'
    );
    for (const p of report.phaseProfiles) {
      const bd = p.phase_breakdown;
      const e1 = computeAmortizedEnergyJ(bd.lifecycle_overhead_j, bd.marginal_inference_energy_j, 1);
      const e10 = computeAmortizedEnergyJ(bd.lifecycle_overhead_j, bd.marginal_inference_energy_j, 10);
      const e100 = computeAmortizedEnergyJ(bd.lifecycle_overhead_j, bd.marginal_inference_energy_j, 100);
      const resStr =
        typeof bd.conservation_residual_j === 'number' ? bd.conservation_residual_j.toExponential(2) : 'n/a';
      lines.push(
        `| ${getEnvironmentLabel(p.environment_profile)} | \`${p.model_name}\` | ${fmt(bd.cold_load_energy_j, 3)} | ${fmt(bd.warm_up_energy_j, 3)} | ${fmt(bd.prefill_energy_j, 3)} | ${fmt(bd.decode_energy_j, 3)} | ${fmt(bd.teardown_energy_j, 3)} | ${fmt(bd.prefill_j_per_input_token, 5)} | ${fmt(bd.decode_j_per_output_token, 5)} | ${resStr} | ${fmt(e1, 3)} | ${fmt(e10, 3)} | ${fmt(e100, 3)} |`
      );
    }
  }

  return lines.join('\n') + '\n';
}

export function exportThesisHtmlClient(report: MultiEnvThesisReport): string {
  const summaryHtml = report.partitionedSummaries
    .map(
      (s) =>
        `<tr><td>${escapeHtml(s.environmentLabel)}</td><td><code>${escapeHtml(s.modelName)}</code></td><td><code>${escapeHtml(s.baselineProtocol)}</code></td><td class="num">${s.accuracyPct !== null ? `${fmt(s.accuracyPct, 1)}% [${fmt(s.wilsonLowPct, 1)}, ${fmt(s.wilsonHighPct, 1)}]` : 'n/a'}</td><td class="num">${fmt(s.latencyMeanS, 2)}</td><td class="num">${fmt(s.grossEnergyMeanJ, 3)}</td><td class="num">${fmt(s.netEnergyMeanJ, 3)}</td><td class="num">${fmt(s.ecpcJ, 3)}</td><td class="num">${fmt(s.validRatePct, 1)}%</td></tr>`
    )
    .join('');

  const phasesHtml = report.phaseProfiles
    .map((p) => {
      const bd = p.phase_breakdown;
      const e1 = computeAmortizedEnergyJ(bd.lifecycle_overhead_j, bd.marginal_inference_energy_j, 1);
      const e10 = computeAmortizedEnergyJ(bd.lifecycle_overhead_j, bd.marginal_inference_energy_j, 10);
      const e100 = computeAmortizedEnergyJ(bd.lifecycle_overhead_j, bd.marginal_inference_energy_j, 100);
      const resStr =
        typeof bd.conservation_residual_j === 'number' ? bd.conservation_residual_j.toExponential(2) : 'n/a';
      return `<tr><td>${escapeHtml(getEnvironmentLabel(p.environment_profile))}</td><td><code>${escapeHtml(p.model_name)}</code></td><td class="num">${fmt(bd.cold_load_energy_j, 3)}</td><td class="num">${fmt(bd.warm_up_energy_j, 3)}</td><td class="num">${fmt(bd.prefill_energy_j, 3)}</td><td class="num">${fmt(bd.decode_energy_j, 3)}</td><td class="num">${fmt(bd.teardown_energy_j, 3)}</td><td class="num">${fmt(bd.prefill_j_per_input_token, 5)}</td><td class="num">${fmt(bd.decode_j_per_output_token, 5)}</td><td class="num">${escapeHtml(resStr)}</td><td class="num">${fmt(e1, 3)}</td><td class="num">${fmt(e10, 3)}</td><td class="num">${fmt(e100, 3)}</td></tr>`;
    })
    .join('');

  return `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8" />
<title>CasualWatt — Report Sperimentale Multi-Ambiente</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #0f172a; background: #fff; margin: 2rem auto; max-width: 1180px; padding: 0 1.5rem; }
  h1 { font-size: 1.65rem; margin-bottom: 0.25rem; }
  h2 { font-size: 1.1rem; margin-top: 2rem; border-bottom: 1px solid #e2e8f0; padding-bottom: 0.35rem; }
  .meta { font-size: 0.85rem; color: #475569; margin-bottom: 1.5rem; }
  table { width: 100%; border-collapse: collapse; margin-top: 0.75rem; font-size: 0.8rem; }
  th, td { border: 1px solid #cbd5e1; padding: 0.45rem 0.6rem; text-align: left; }
  th { background: #f8fafc; font-weight: 600; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; font-family: ui-monospace, SFMono-Regular, monospace; }
  code { font-family: ui-monospace, SFMono-Regular, monospace; }
</style>
</head>
<body>
  <h1>CasualWatt — Report Sperimentale Multi-Ambiente</h1>
  <div class="meta">Generato (UTC): <code>${escapeHtml(report.generatedAtUtc)}</code> · Repliche: <strong>${report.totalRuns}</strong> · Segmenti 5-fasi: <strong>${report.totalPhaseSegments}</strong></div>
  <div style="border:1px solid #cbd5e1;background:#f8fafc;border-radius:8px;padding:0.75rem 1rem;margin-bottom:1.25rem;font-size:0.82rem;color:#334155;">
    <strong>Nota metrologica sui sensori interni (EMI / RAPL / NVML):</strong> i contatori hardware integrati non dispongono di certificazione di fabbrica ISO/GUM <code>k=1</code>. Lo stato <strong>Measured / Valid</strong> attesta la stabilità operativa della sessione (<code>CV ≤ 10%</code>, <code>Deriva ≤ 15%</code>, <code>E_inc ≥ 0</code>).
  </div>
  <h2>1. Riepilogo Energetico e Accuratezza (Partizionato per Dominio)</h2>
  <table>
    <thead><tr><th>Ambiente</th><th>Modello</th><th>Baseline</th><th class="num">Acc. % (Wilson 95%)</th><th class="num">Lat. (s)</th><th class="num">Gross (J)</th><th class="num">Net (J)</th><th class="num">ECPC (J)</th><th class="num">Valid %</th></tr></thead>
    <tbody>${summaryHtml || '<tr><td colspan="9">Nessun dato</td></tr>'}</tbody>
  </table>
  <h2>2. Decomposizione Energetica 5-Fasi e Ammortamento E_eff(N)</h2>
  <table>
    <thead><tr><th>Ambiente</th><th>Modello</th><th class="num">Cold (J)</th><th class="num">Warm (J)</th><th class="num">Prefill (J)</th><th class="num">Decode (J)</th><th class="num">Teardown (J)</th><th class="num">Pref. J/tok</th><th class="num">Dec. J/tok</th><th class="num">Residuo</th><th class="num">E_eff(1)</th><th class="num">E_eff(10)</th><th class="num">E_eff(100)</th></tr></thead>
    <tbody>${phasesHtml || '<tr><td colspan="13">Nessun profilo 5-fasi</td></tr>'}</tbody>
  </table>
</body>
</html>`;
}

export function exportPhaseSegmentsCsvClient(segments: PhaseSegmentCsvRow[]): string {
  const headers = [
    'campaign_stamp',
    'environment_profile',
    'source_type',
    'model_name',
    'baseline_protocol',
    'prompt_id',
    'replicate',
    'energy_method',
    'energy_domain',
    'phase',
    'provenance',
    'duration_s',
    'average_power_w',
    'gross_energy_j',
    'baseline_energy_j',
    'incremental_energy_j',
    'share_of_total_gross_pct',
    'share_of_total_incremental_pct',
    'uncertainty_j',
    'tokens',
    'joules_per_token',
    'gross_joules_per_token',
    'ollama_reported_duration_s',
    'min_reliable_duration_s',
    'quality_verdict',
    'quality_raw_status',
    'quality_reasons',
    'conservation_verified',
    'conservation_residual_j',
    'lifecycle_overhead_j',
    'marginal_inference_energy_j',
    'amortized_n1_j',
    'amortized_n10_j',
    'amortized_n50_j',
    'amortized_n100_j'
  ];

  const rows = segments.map((s) =>
    [
      s.campaignStamp,
      s.environmentProfile,
      s.sourceType,
      s.modelName,
      s.baselineProtocol,
      s.promptId,
      s.replicate,
      s.energyMethod,
      s.energyDomain,
      s.phase,
      s.provenance,
      s.durationS ?? '',
      s.averagePowerW ?? '',
      s.grossEnergyJ ?? '',
      s.baselineEnergyJ ?? '',
      s.incrementalEnergyJ ?? '',
      s.shareGrossPct ?? '',
      s.shareIncPct ?? '',
      s.uncertaintyJ ?? '',
      s.tokens ?? '',
      s.joulesPerToken ?? '',
      s.grossJoulesPerToken ?? '',
      s.ollamaReportedDurationS ?? '',
      s.minReliableDurationS ?? '',
      s.qualityVerdict,
      s.qualityRawStatus,
      s.qualityReasons,
      s.conservationVerified ?? '',
      s.conservationResidualJ ?? '',
      s.lifecycleOverheadJ ?? '',
      s.marginalInferenceEnergyJ ?? '',
      s.amortizedN1J ?? '',
      s.amortizedN10J ?? '',
      s.amortizedN50J ?? '',
      s.amortizedN100J ?? ''
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  return [headers.join(','), ...rows].join('\n') + '\n';
}

export function exportCampaignRunsCsvClient(campaigns: LoadedThesisCampaign[]): string {
  const headers = [
    'timestamp_utc',
    'environment_profile',
    'baseline_protocol',
    'model_name',
    'prompt_id',
    'task_class',
    'replicate',
    'status',
    'latency_s',
    'ttft_s',
    'prompt_tokens',
    'completion_tokens',
    'energy_method',
    'energy_domain',
    'gross_energy_j',
    'baseline_power_w',
    'baseline_drift_pct',
    'net_or_modelled_energy_j',
    'cold_load_energy_j',
    'warm_up_energy_j',
    'prefill_energy_j',
    'decode_energy_j',
    'teardown_energy_j',
    'prefill_j_per_input_token',
    'decode_j_per_output_token',
    'lifecycle_overhead_j',
    'marginal_inference_energy_j',
    'conservation_verified',
    'conservation_residual_j',
    'uncertainty_j',
    'quality_verdict',
    'quality_raw_status',
    'auto_correct'
  ];

  const rows: string[] = [];
  for (const camp of campaigns) {
    const envP = inferCampaignEnvironment(camp);
    for (const r of camp.runs || []) {
      rows.push(
        [
          r.timestamp_utc ?? '',
          r.environment_profile || envP,
          r.baseline_protocol ?? '',
          r.model_name ?? '',
          r.prompt_id ?? '',
          r.task_class ?? '',
          r.replicate ?? '',
          r.status ?? '',
          r.latency_s ?? '',
          r.ttft_s ?? '',
          r.prompt_tokens ?? '',
          r.completion_tokens ?? '',
          r.energy_method ?? '',
          r.energy_domain ?? '',
          r.gross_energy_j ?? '',
          r.baseline_power_w ?? '',
          r.baseline_drift_pct ?? '',
          r.net_or_modelled_energy_j ?? '',
          r.cold_load_energy_j ?? r.phase_breakdown?.cold_load_energy_j ?? '',
          r.warm_up_energy_j ?? r.phase_breakdown?.warm_up_energy_j ?? '',
          r.prefill_energy_j ?? r.phase_breakdown?.prefill_energy_j ?? '',
          r.decode_energy_j ?? r.phase_breakdown?.decode_energy_j ?? '',
          r.teardown_energy_j ?? r.phase_breakdown?.teardown_energy_j ?? '',
          r.prefill_j_per_input_token ?? r.phase_breakdown?.prefill_j_per_input_token ?? '',
          r.decode_j_per_output_token ?? r.phase_breakdown?.decode_j_per_output_token ?? '',
          r.lifecycle_overhead_j ?? r.phase_breakdown?.lifecycle_overhead_j ?? '',
          r.marginal_inference_energy_j ?? r.phase_breakdown?.marginal_inference_energy_j ?? '',
          r.conservation_verified ?? r.phase_breakdown?.conservation_verified ?? '',
          r.conservation_residual_j ?? r.phase_breakdown?.conservation_residual_j ?? '',
          r.uncertainty_j ?? '',
          r.quality_verdict ?? '',
          r.quality_raw_status ?? '',
          r.auto_correct ?? ''
        ]
          .map(escapeCsvCell)
          .join(',')
      );
    }
  }
  return [headers.join(','), ...rows].join('\n') + '\n';
}
