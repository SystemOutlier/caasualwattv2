export type Language = 'en' | 'it';

export type AppTab = 'bench' | 'comparator' | 'hardware' | 'batch' | 'history' | 'results' | 'guide';

export type HardwareCategory = 'apple_silicon' | 'nvidia_gpu' | 'amd_gpu' | 'cpu_only' | 'custom';

export type RawQualityStatus = 'VALID' | 'QUALIFIED' | 'INCONCLUSIVE' | 'INVALID' | 'UNAVAILABLE';
export type QualityStatus = RawQualityStatus;
export type QualityBadge3 = 'VALID' | 'UNCERTAIN' | 'UNAVAILABLE';

export type EstimandKind = 'measured' | 'derived' | 'allocated' | 'modelled';

export type ExecutionTarget = 'local_ollama' | 'cloud_model';

export type CloudProviderId =
  | 'gemini'
  | 'openai'
  | 'azure_openai'
  | 'anthropic'
  | 'mistral'
  | 'cohere'
  | 'huggingface'
  | 'litellm'
  | 'bytedance'
  | 'kling_ai'
  | 'runway';

export type CloudProviderCapability = 'chat_completions' | 'video_impacts';

export type EnergyDomain =
  | 'host_emi'
  | 'host_rapl'
  | 'gpu_nvml'
  | 'external_meter'
  | 'cloud_server'
  | 'network_nic'
  | 'simulated_physics'
  | 'unavailable';

export type BaselineProtocolId = 'baseline_v2' | 'baseline_legacy_v1';

export type ExecutionEnvironmentMode = 'quiet_lab' | 'real_world';

export type ExecutionMode = 'benchmark_headless' | 'live_interactive';

export type SafetyControlMode = 'observe' | 'guided' | 'dedicated' | 'controlled';

export interface ServerNetworkInfo {
  host: string;
  port: number;
  bindOrigin: 'cli' | 'env' | 'auto-container' | 'auto-local' | string;
  dockerOrLabDetected: boolean;
  webServerActive: boolean;
  executionModeDefault: ExecutionMode;
  proxyBridgePath: string;
  bridgeConfiguredTarget: string | null;
}

export interface HardwareProfile {
  id: string;
  name: string;
  category: HardwareCategory;
  architecture: string;
  idleWatts: number;
  maxComputeWatts: number;
  memoryBandwidthGBs: number;
  vramGB: number;
  efficiencyCoefficient: number;
  notes?: string;
  isCustom?: boolean;
}

export interface OllamaModelInfo {
  id: string;
  name: string;
  tag: string;
  family: string;
  parameterSizeB: number;
  parameterLabel: string;
  defaultQuantization: string;
  memorySizeGB: number;
  contextLength: number;
  description: string;
  category: 'general' | 'reasoning' | 'code' | 'small' | 'large' | 'cloud';
  isInstalledOnOllama?: boolean;
  diskSizeBytes?: number;
  quantization?: string;
  isCloud?: boolean;
  cloudProviderId?: CloudProviderId;
  cloudModelId?: string;
  cloudCapability?: CloudProviderCapability;
  architectureKnown?: boolean;
  isParameterCountEstimated?: boolean;
  isDeprecatedHeuristicOnly?: boolean;
}

export interface CloudProviderInfo {
  id: CloudProviderId;
  label: string;
  envVar: string;
  configured: boolean;
  capability: CloudProviderCapability;
  defaultModel: string;
  models: string[];
}

export interface QuantizationLevel {
  id: string;
  name: string;
  bitsPerWeight: number;
  memoryMultiplier: number;
  computePenaltyMultiplier: number;
  description: string;
}

export interface CarbonGridRegion {
  code: string;
  name: string;
  flag: string;
  gCO2PerKWh: number;
  defaultCostPerKWh: number;
  currency: string;
  currencySymbol: string;
}

export interface EnergyEquivalencies {
  smartphoneCharges: number;
  electricCarMeters: number;
  boiledWaterMl: number;
  ledBulbMinutes: number;
}

export interface RawSample {
  seq: number;
  monotonicMs: number;
  wallTimeUtc: string;
  timestampUtc?: string;
  actualIntervalS?: number | null;
  requestedIntervalS?: number | null;
  counterId?: string;
  watts: number | null;
  phase: 'baseline_pre' | 'cold_load' | 'warmup' | 'prefill' | 'decoding' | 'baseline_post' | 'judge';
  domain: EnergyDomain;
  tokensSoFar: number;
}

export interface BaselineBlock {
  blockIndex: number;
  period: 'pre' | 'post';
  durationS: number;
  meanWatts: number;
  energyJ: number;
}

export type NetworkProfileId =
  | 'disabled'
  | 'carbon_trust_2021_fixed'
  | 'carbon_trust_2021_mobile'
  | 'swdm_v4_2024_global_network'
  | 'mytton_2024_power_model'
  | 'aslan_2018_fixed_2015'
  | 'baliga_2011_public_cloud'
  | 'custom_explicit';

export type NetworkModelFamily = 'none' | 'volume_based' | 'power_model';

export type NetworkTemporalStatus =
  | 'default_disabled'
  | 'contemporary_post_2020'
  | 'parametric_2024'
  | 'historical_legacy'
  | 'user_supplied';

export type NetworkAllocationBasis = 'none' | 'attributional_average' | 'power_time_model';

export interface NetworkPowerModelParams {
  baseloadPowerW: number;
  dynamicWPerMbps?: number;
  durationSec: number;
  scopeNote?: string;
}

export interface NetworkProfileDescriptor {
  profileId: NetworkProfileId;
  version: string;
  label: string;
  joulesPerByte: number | null;
  originalValue: string | null;
  sourceCitation: string | null;
  doi: string | null;
  publicationYear: number | null;
  dataReferenceYear: string | null;
  pagesOrSection: string | null;
  networkTechnology: string;
  includedBoundary: string[];
  excludedComponents: string[];
  applicabilityLimits: string[];
  nonInterchangeableWith: NetworkProfileId[];
  experimentallyValidated: boolean;
  modelFamily: NetworkModelFamily;
  temporalStatus: NetworkTemporalStatus;
  allocationBasis: NetworkAllocationBasis;
  technologySpecific: boolean;
  usageWarning: string | null;
}

export type UncertaintySemantics =
  | 'gum_standard_k1'
  | 'conservative_bound_p412'
  | 'sensor_reported_unqualified'
  | 'modelled_range_interval_semi_width'
  | 'analytical_scenario_envelope_non_metrological'
  | 'heuristic_assumed_percent'
  | 'partial_or_unqualified'
  | 'unavailable';

export interface IncrementalUncertaintyBudget {
  standardUncertaintyJ: number | null;
  conservativeBoundJ: number | null;
  partialBaselineStandardUncertaintyJ: number | null;
  partialBaselineConservativeBoundJ: number | null;
  partialGrossStandardUncertaintyJ: number | null;
  partialGrossConservativeBoundJ: number | null;
  partialGrossUnqualifiedUncertaintyJ: number | null;
  independenceAssumed: boolean;
  gumPropagationMethod: string;
  boundPropagationMethod: string;
  reasons: string[];
}

export interface BaselineSessionEvidence {
  protocol: BaselineProtocolId;
  blocks: BaselineBlock[];
  preMeanWatts: number;
  postMeanWatts: number | null;
  baselineWatts: number;
  driftWatts: number | null;
  uncertaintyWatts: number;
  uncertaintyMethod: 'semi_range_n3' | 'bounded_adaptive' | 'legacy_median_pre';
  standardUncertaintyW?: number | null;
  standardUncertaintyReason?: string;
  conservativeBoundW?: number | null;
  uncertaintySemantics?: UncertaintySemantics;
  estimatorSeAutocorrelationAccounted?: boolean;
  isStable: boolean;
  statusReason?: string;
}

export interface TypedEnergyEstimand {
  kind: EstimandKind;
  domain: EnergyDomain;
  method: string;
  joules: number | null;
  uncertaintyJ: number | null;
  status: QualityStatus;
  uncertaintySemantics?: UncertaintySemantics;
  coverageFactorK?: number | null;
  qualifiedForGum?: boolean;
  uncertaintyMethod?: string;
  standardUncertaintyJ?: number | null;
  conservativeBoundJ?: number | null;
  partialBaselineStandardUncertaintyJ?: number | null;
  partialBaselineConservativeBoundJ?: number | null;
  partialGrossUncertaintyJ?: number | null;
  uncertaintyBudget?: IncrementalUncertaintyBudget | null;
  tier?: string;
  itEnergyJ?: number | null;
  pue?: number | null;
  pueOverheadJ?: number | null;
  prefillEnergyJ?: number | null;
  decodeEnergyJ?: number | null;
  rangeMinJ?: number | null;
  rangeMaxJ?: number | null;
  unavailableReason?: string | null;
  provenanceSummary?: string | null;
  networkProfile?: {
    profileId: NetworkProfileId;
    version: string;
    doi: string | null;
    joulesPerByte: number | null;
    sourceCitation: string | null;
    scopeNote?: string;
    modelFamily?: NetworkModelFamily;
    temporalStatus?: NetworkTemporalStatus;
    allocationBasis?: NetworkAllocationBasis;
    technologySpecific?: boolean;
    experimentallyValidated?: boolean;
    modelLabel?: string;
    usageWarning?: string | null;
    baseloadPowerW?: number | null;
    dynamicWPerMbps?: number | null;
    effectiveBitrateMbps?: number | null;
    baseloadEnergyJ?: number | null;
    dynamicEnergyJ?: number | null;
  };
}

export interface QualityMetricsSnapshot {
  snr: number | null;
  driftPercent: number | null;
  cvPercent: number | null;
  quiescenceReady?: boolean;
  reasons: string[];
}

export interface BenchmarkMetrics {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  promptDurationMs: number;
  evalDurationMs: number;
  totalDurationMs: number;
  tokensPerSecond: number;
  avgPowerWatts: number | null;
  peakPowerWatts: number | null;

  grossEnergy: TypedEnergyEstimand;
  incrementalEnergy: TypedEnergyEstimand;
  allocatedEnergy: TypedEnergyEstimand;
  cloudModelledEnergy: TypedEnergyEstimand | null;
  networkEnergy: TypedEnergyEstimand | null;
  judgeEnergy: TypedEnergyEstimand | null;

  totalJoules: number | null;
  incrementalJoules: number | null;
  edpJS?: number | null;
  ed2pJS2?: number | null;
  totalWattHours: number | null;
  whPerToken: number | null;
  joulesPerToken: number | null;
  joulesPerTotalToken?: number | null;
  joulesPerOutputToken?: number | null;
  cost: number | null;
  co2Grams: number | null;
  equivalencies: EnergyEquivalencies | null;
}

export interface ExperimentProtocolRecord {
  schemaVersion: 'casualwatt.protocol/0.3';
  goal: string;
  baselineProtocol: BaselineProtocolId;
  environmentMode: ExecutionEnvironmentMode;
  safetyMode: SafetyControlMode;
  skipWarmup: boolean;
  isColdStart: boolean;
  maxQueue: 1;
  targetSampleRateHz: number;
  effectiveSampleRateHz: number;
}

export interface CloudTimingBreakdown {
  ttftE2eMs: number | null;
  networkHeadersWaitMs: number | null;
  decodeDurationMs: number | null;
  totalLatencyMs: number;
  decodeTpsStream: number | null;
  tpsBasis: 'inter_token_stream' | 'e2e_non_streaming' | 'simulated_stream';
  providerProcessingTimeMs: number | null;
  isStreaming: boolean;
}

export interface HttpByteAttribution {
  uncompressedHttpPayloadBytes: number;
  requestPayloadBytes: number;
  responsePayloadBytes: number;
  compressedWireBytes: number | null;
  headerBytes: number | null;
  sseFramingBytes: number;
  networkTransferDurationS: number;
  contentEncoding: string | null;
  byteAttributionScope:
    | 'exact_http_body_and_wire_measured'
    | 'exact_http_body_stream_wire_measured'
    | 'sdk_payload_approximation';
}

export interface BenchmarkResult extends BenchmarkMetrics {
  id: string;
  runId: string;
  timestamp: number;
  wallTimeUtc: string;
  executionTarget: ExecutionTarget;
  cloudProvider?: CloudProviderId;
  modelName: string;
  modelTag: string;
  quantization: string;
  hardware: HardwareProfile;
  gridRegion: CarbonGridRegion;
  promptText: string;
  responseSnippet: string;
  isSimulated: boolean;
  sourceMode:
    | 'simulator'
    | 'ollama_live_modelled_power'
    | 'sensor_bridge_live'
    | 'cloud_api_live'
    | 'cloud_simulator';
  rawStatus: RawQualityStatus;
  qualityStatus: RawQualityStatus;
  qualityBadge: QualityBadge3;
  qualityMetrics?: QualityMetricsSnapshot;
  qualityNotes: string[];
  protocolRecord: ExperimentProtocolRecord;
  baselineEvidence: BaselineSessionEvidence;
  rawSamples: RawSample[];
  powerHistory: { timestamp: number; watts: number; tokens: number }[];
  savedFileId?: string;
  cloudTiming?: CloudTimingBreakdown | null;
  httpByteAttribution?: HttpByteAttribution | null;
  operationalProvenance?: {
    executionMode: ExecutionMode;
    webServerActive: boolean;
    uiActive: boolean;
    environmentMode: ExecutionEnvironmentMode;
    baselineProtocol: BaselineProtocolId;
    bridgeSamplingStats?: {
      sampleCount: number;
      requestedIntervalS: number | null;
      actualIntervalMedianS: number | null;
    };
  };
  evaluation?: {
    taskId?: string;
    isCorrect: boolean | null;
    correctnessVerdict: 'correct' | 'incorrect' | 'indeterminate' | 'unverified';
    complianceStatus: 'pass' | 'fail' | 'not_evaluated';
    lexicalOverlapScore?: number | null;
    lexicalOverlapMethod?: 'token_set_overlap';
    scorerId: string;
    validationReason?: string;
    complianceReason?: string;
    correctnessReason?: string;
    judgeEnergyJ: number | null;
    ecpcJ?: number | null;
    ecpcGrossJ?: number | null;
    ecpcIncrementalJ?: number | null;
    energyPerOutputTokenCorrectResponsesJ?: number | null;
    posteriorMae?: number | null;
    posteriorRmse?: number | null;
    evidenceConsistency?: number | null;
    topStateMatch?: boolean | null;
    distributionValid?: boolean | null;
    testsPassed?: number;
    testsTotal?: number;
  };
}

export interface HostHardwareDetection {
  detected: boolean;
  hostname: string;
  osPlatform: string;
  osArch: string;
  cpuModel: string;
  cpuCores: number;
  ramGB: number;
  gpuName: string | null;
  gpuVramGB: number | null;
  gpuPowerLimitW: number | null;
  source: 'local_os_probe' | 'browser_fallback';
  profile: HardwareProfile;
}

export interface BridgeCapabilityInfo {
  method: string;
  domain: string;
  unit?: string;
  available: boolean;
  reason?: string;
  cumulative_counter?: boolean;
}

export interface QuiescenceReport {
  mode: string;
  quiet_ready: boolean;
  ac_power: boolean | null;
  cpu_busy_pct: number | null;
  active_power_plan: string | null;
  warnings: string[];
  recommended_actions?: string[];
}

export interface OllamaServerConfig {
  host: string;
  isConnected: boolean;
  version?: string;
  availableModels: string[];
  modelDetails: { name: string; size: number; parameterSize?: string; quantization?: string }[];
  mode: 'live' | 'simulation';
  isChecking: boolean;
  lastChecked?: number;
  sensorBridgeHost: string;
  sensorBridgeConnected: boolean;
  sensorBridgeProvider?: string;
  bridgeCapabilities?: Record<string, BridgeCapabilityInfo>;
  bridgeQuiescence?: QuiescenceReport | null;
  networkInfo?: ServerNetworkInfo | null;
}

export interface ParetoCandidateMetric {
  id: string;
  label: string;
  executionTarget?: ExecutionTarget;
  datasetId?: string;
  datasetRevision?: string;
  split?: string;
  scorerId?: string;
  scorerVersion?: string;
  energyMethod?: string;
  paretoPartitionKey?: string;
  accuracyScored: number;
  coverage: number;
  energyPerCorrectJ: number | null;
  ecpcGrossJ?: number | null;
  ecpcIncrementalJ?: number | null;
  ecpcMedianJ?: number | null;
  ecpcStdDevJ?: number | null;
  energyPerOutputTokenCorrectResponsesJ?: number | null;
  meanEnergyPerAttemptJ: number | null;
  ci95Accuracy: [number, number];
  isOnFrontier: boolean;
  domain: EnergyDomain;
  rawStatus?: RawQualityStatus;
  qualityBadge?: QualityBadge3;
}

export type SchemaValidationMode =
  | 'non_empty'
  | 'json_keys'
  | 'regex'
  | 'substring'
  | 'exact_match'
  | 'code_execution'
  | 'numeric'
  | 'json_exact'
  | 'exact_normalized'
  | 'exact'
  | 'bayesian_distribution';

export type TaskDifficulty = 'easy' | 'medium' | 'hard';
export type TaskEvaluationMode = 'ground_truth' | 'reference_free' | 'hybrid';
export type SuiteDomainGroup =
  | 'all'
  | 'data'
  | 'reasoning'
  | 'coding'
  | 'language'
  | 'instruction'
  | 'knowledge'
  | 'bayesian';
export type BayesianExperimentMode = 'bayesian_reasoning' | 'bayesian_tool_use';

export interface CodeExecutionTestCase {
  input: unknown[];
  expectedOutput?: unknown;
  expectedException?: string;
}

export interface CodeExecutionSpec {
  language: 'python';
  entryPoint: string;
  tests: CodeExecutionTestCase[];
}

export interface NumericValidationSpec {
  expected: number;
  absoluteTolerance?: number;
  relativeTolerance?: number;
  requireInteger?: boolean;
  precisionDecimals?: number;
  unit?: string;
}

export interface JsonExactValidationSpec {
  expected: unknown;
  ignoreObjectKeyOrder?: boolean;
  numericAbsoluteTolerance?: number;
}

export interface ExactNormalizedValidationSpec {
  expected: string;
  normalization: Array<'trim' | 'casefold' | 'collapse_whitespace' | 'line_endings'>;
}

export interface BayesianDistributionSpec {
  variable: string;
  states: string[];
  expectedProbabilities: Record<string, number>;
  tolerance?: number;
  evidenceSummary?: string;
  experimentalMode?: BayesianExperimentMode;
  cptVerified?: boolean;
}

export interface TestTaskItem {
  id: string;
  category: string;
  categoryIt: string;
  domainGroup?: SuiteDomainGroup;
  difficulty?: TaskDifficulty;
  language?: string;
  evaluationMode?: TaskEvaluationMode;
  tags?: string[];
  name: string;
  prompt: string;
  validationMode: SchemaValidationMode;
  requiredJsonKeys?: string[];
  regexPattern?: string;
  regexFlags?: string;
  expectedSubstring?: string;
  expectedExact?: string;
  expectedGroundTruth?: string;
  expectedOutput?: unknown;
  numericSpec?: NumericValidationSpec;
  jsonExactSpec?: JsonExactValidationSpec;
  exactNormalizedSpec?: ExactNormalizedValidationSpec;
  codeExecutionSpec?: CodeExecutionSpec;
  bayesianSpec?: BayesianDistributionSpec;
  referenceSolutionEvaluatorOnly?: string;
  minLength?: number;
}

export interface TestSchemaSuite {
  id: string;
  name: string;
  description: string;
  createdAtUtc: string;
  version?: string;
  isStandardized?: boolean;
  domainGroup?: SuiteDomainGroup;
  evaluationMode?: TaskEvaluationMode;
  bayesianExperimentMode?: BayesianExperimentMode;
  executionConfig?: {
    repetitions?: number;
    temperature?: number;
    timeoutSeconds?: number;
  };
  tasks: TestTaskItem[];
}

export interface ComparisonCandidateSummary extends ParetoCandidateMetric {
  modelTag: string;
  quantization: string;
  cloudProvider?: CloudProviderId;
  replicates: number;
  totalAttempts: number;
  correctCount: number;
  meanLatencyMs: number;
  meanTokensPerSec: number;
  cloudModelledJPerAttempt: number | null;
  networkJPerAttempt: number | null;
}

export interface ComparisonExperimentReport {
  schemaVersion: 'casualwatt.comparison-report/2.0';
  reportKind: 'comparison';
  experimentId: string;
  title: string;
  wallTimeUtc: string;
  hardwareName: string;
  gridRegionName: string;
  suiteName: string;
  replicates: number;
  algorithmVersion?: string;
  baselineProtocolVersion?: string;
  validatorVersion?: string;
  groundTruthSource?: string;
  energyCalculationMethod?: string;
  candidates: ComparisonCandidateSummary[];
  runs: BenchmarkResult[];
}

export interface SavedResultSummary {
  fileId: string;
  fileName: string;
  savedAtUtc: string;
  reportKind: 'single_run' | 'batch' | 'comparison' | string;
  title: string;
  modelName?: string;
  qualityBadge?: QualityBadge3 | string;
  rawStatus?: RawQualityStatus | string;
  sizeBytes: number;
  source: 'server' | 'bridge';
}
