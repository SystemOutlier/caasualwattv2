export type Language = 'en' | 'it';

export type AppTab = 'bench' | 'mudilab' | 'campaign' | 'comparator' | 'hardware' | 'batch' | 'history' | 'results' | 'latex_editor' | 'guide';

export type HardwareCategory = 'apple_silicon' | 'nvidia_gpu' | 'amd_gpu' | 'cpu_only' | 'custom';

export type RawQualityStatus = 'VALID' | 'QUALIFIED' | 'INCONCLUSIVE' | 'INVALID' | 'UNAVAILABLE';
export type QualityStatus = RawQualityStatus;
export type QualityBadge3 = 'VALID' | 'UNCERTAIN' | 'UNAVAILABLE';

export type EstimandKind = 'measured' | 'derived' | 'allocated' | 'modelled' | 'unknown';

export type ExecutionTarget = 'local_ollama' | 'cloud_model';

export type CloudProviderId =
  | 'gemini'
  | 'groq'
  | 'openrouter'
  | 'nvidia'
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
  | 'cpu_package'
  | 'gpu_device'
  | 'unknown'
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
  activeParametersB?: number;
  isEcoLogitsSimulation?: boolean;
  ecoLogitsArchitectureType?: 'dense' | 'moe' | 'video_dit';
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
  isEcoLogitsNative?: boolean;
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
  phase: 'baseline_pre' | 'cold_load' | 'warmup' | 'prefill' | 'decoding' | 'teardown' | 'baseline_post' | 'judge';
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
  incrementalBelowNoiseFloor?: boolean;
  incrementalSignalStatus?: IncrementalSignalStatus;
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

export type IncrementalSignalStatus =
  | 'above_noise_floor'
  | 'below_noise_floor'
  | 'negative_subtraction_observed'
  | 'unavailable';

export type MaefTaskClass =
  | 'numeric_exact_or_tol'
  | 'multiple_choice'
  | 'exact_canonical'
  | 'structured_json_value'
  | 'bayesian_distribution'
  | 'code_execution'
  | 'instruction_constraints_only'
  | 'factual_open_ended'
  | 'reasoning_open_ended'
  | 'hybrid_constrained_open_ended'
  | 'reference_free_generation';

export type MaefExecutionStatus = 'completed' | 'operational_failure';

export type MaefEvaluationLayer =
  | 'L2_deterministic'
  | 'L3_semantic_judge'
  | 'L4_human_adjudicated'
  | 'none';

export type MaefCorrectnessVerdict =
  | 'correct'
  | 'incorrect'
  | 'partially_correct'
  | 'unverified'
  | 'abstained'
  | 'indeterminate'
  | 'not_applicable';

export type MaefConstraintType =
  | 'max_length'
  | 'min_length'
  | 'required_sections'
  | 'format_regex'
  | 'json_schema'
  | 'item_count'
  | 'language'
  | 'forbidden_terms'
  | 'custom';

export interface MaefConstraintSpec {
  constraintId: string;
  constraintType: MaefConstraintType;
  expectedSpec: string;
  minLength?: number;
  maxLength?: number;
  requiredSections?: string[];
  regexPattern?: string;
  regexFlags?: string;
  requiredJsonKeys?: string[];
  expectedItemCount?: number;
  forbiddenTerms?: string[];
}

export interface MaefConstraintResult {
  constraintId: string;
  constraintType: MaefConstraintType;
  passed: boolean;
  observedValue: string | number | null;
  expectedSpec: string;
}

export interface MaefComplianceDetails {
  passedConstraints: number;
  failedConstraints: number;
  totalConstraints: number;
  constraintResults: MaefConstraintResult[];
}

export interface MaefProportionCI {
  estimate: number;
  low: number;
  high: number;
  successes: number;
  trials: number;
  confidence: number;
  method: 'wilson' | 'clopper_pearson';
}

export interface MaefOriginL2Summary {
  scorerId: string;
  scorerVersion: string;
  verdict: MaefCorrectnessVerdict;
  partialScore: number | null;
  rationale: string;
}

export interface MaefHumanAdjudicationRecord {
  adjudicationId: string;
  replacesLayer: 'L2_deterministic' | 'L3_semantic_judge' | 'none';
  annotatorCount: number;
  annotatorVotes: MaefCorrectnessVerdict[];
  adjudicatedVerdict: MaefCorrectnessVerdict;
  adjudicatedPartialScore: number | null;
  adjudicationComplete: boolean;
  adjudicatedAtUtc: string;
  adjudicatorId?: string;
  adjudicationRationale?: string;
}

export type MaefJudgeCalibrationStatus =
  | 'uncalibrated'
  | 'calibrated'
  | 'calibration_failed'
  | 'calibration_expired';

export type MaefRubricDimension =
  | 'factual_accuracy'
  | 'completeness'
  | 'reasoning_coherence'
  | 'relevance_and_non_hallucination';

export type MaefEvidenceSource = 'candidate_response' | 'reference_answer' | 'prompt';

export interface MaefSemanticRubricScores {
  factualAccuracy: 0 | 1 | 2;
  completeness: 0 | 1 | 2;
  reasoningCoherence: 0 | 1 | 2;
  relevanceAndNonHallucination: 0 | 1 | 2;
}

export interface MaefSemanticRubricWeights {
  factualAccuracy: number;
  completeness: number;
  reasoningCoherence: number;
  relevanceAndNonHallucination: number;
}

export interface MaefSemanticEvidenceSpan {
  source: MaefEvidenceSource;
  quote: string;
  charStart?: number | null;
  charEnd?: number | null;
  dimension: MaefRubricDimension;
  claim: string;
  anchored: boolean;
  resolvedStart: number | null;
  resolvedEnd: number | null;
  anchorError: string | null;
}

export interface MaefSemanticJudgeRequest {
  taskId: string;
  taskClass: MaefTaskClass;
  prompt: string;
  candidateResponse: string;
  referenceAnswer?: string | null;
  rubricCriteria?: string | null;
  candidateModelId?: string | null;
  judgeProvider: string;
  judgeModelId: string;
  promptVersion?: string;
  minConfidence?: number;
  minCandidateEvidenceSpans?: number;
  allowReferenceFreeFactualVerdict?: boolean;
  rubricWeights?: MaefSemanticRubricWeights;
}

export interface MaefSemanticJudgeResult {
  schemaVersion: 'casualwatt.semantic-judge-result/1.0';
  taskId: string;
  taskClass: MaefTaskClass;
  rawVerdict: MaefCorrectnessVerdict | null;
  guardedVerdict: MaefCorrectnessVerdict;
  activeEvaluationLayer: 'L3_semantic_judge' | 'none';
  partialScore: number | null;
  rubricScores: MaefSemanticRubricScores | null;
  rubricWeights: MaefSemanticRubricWeights;
  confidence: number | null;
  evidenceSpans: MaefSemanticEvidenceSpan[];
  anchoredEvidenceCount: number;
  anchoredCandidateEvidenceCount: number;
  unanchoredEvidenceCount: number;
  rationale: string;
  calibrationStatus: MaefJudgeCalibrationStatus;
  calibrationVersion: string | null;
  verifiedEligible: false;
  guardTriggered: boolean;
  guardFlags: string[];
  abstentionReason: string | null;
  requiresHumanReview: boolean;
  sameModelWarning: boolean;
  sameFamilyWarning: boolean;
  judgeProvider: string;
  judgeModelId: string;
  promptVersion: string;
  judgePromptTokens: number | null;
  judgeCompletionTokens: number | null;
  judgeLatencyMs: number | null;
  judgeEnergyJ: number | null;
}

export type MaefAnnotationProvenance =
  | 'real_human_blind'
  | 'real_human_adjudicated'
  | 'synthetic_fixture'
  | 'llm_generated_fixture'
  | 'automated_test_fixture';

export interface MaefHumanAnnotatorRating {
  annotatorId: string;
  verdict: MaefCorrectnessVerdict;
  partialScore?: number | null;
  blindToJudgeOutput: boolean;
  blindToCandidateModel: boolean;
  blindToOtherAnnotators: boolean;
  annotatedAtUtc: string;
  rationale?: string;
}

export interface MaefCalibrationItem {
  itemId: string;
  taskId: string;
  taskClass: MaefTaskClass;
  candidateModelId?: string | null;
  provenance: MaefAnnotationProvenance;
  ratings: MaefHumanAnnotatorRating[];
  adjudicatorVerdict?: MaefCorrectnessVerdict | null;
  adjudicatorPartialScore?: number | null;
  adjudicatorId?: string | null;
  adjudicatedAtUtc?: string | null;
  adjudicationRationale?: string | null;
  judgeVerdict: MaefCorrectnessVerdict;
  judgePartialScore?: number | null;
  judgeConfidence?: number | null;
  sameFamilyWarning?: boolean;
  promptTuningSetIds?: string[];
}

export interface MaefIaaMetrics {
  nDoubleAnnotated: number;
  nTotalRaters: number;
  observedAgreement: number | null;
  cohensKappaUnweighted: number | null;
  cohensKappaQuadraticWeighted: number | null;
  krippendorffsAlphaNominal: number | null;
  krippendorffsAlphaOrdinal: number | null;
  gwetsAc1: number | null;
  allAnnotatorsBlind: boolean;
}

export interface MaefConfidenceBin {
  binIndex: number;
  lowerBound: number;
  upperBound: number;
  count: number;
  meanConfidence: number;
  empiricalAccuracy: number;
  absGap: number;
}

export interface MaefConfidenceCalibrationMetrics {
  nScored: number;
  brierScore: number | null;
  ece: number | null;
  mce: number | null;
  bins: MaefConfidenceBin[];
}

export interface MaefConfusionMatrix {
  tp: number;
  fp: number;
  tn: number;
  fn: number;
}

export interface MaefRobustnessAudit {
  paraphrasePairs: number;
  paraphraseFlipRate: number | null;
  negationCases: number;
  negationFalseAcceptRate: number | null;
  orderPairs: number;
  orderFlipRate: number | null;
  verbosityCases: number;
  verbosityFalseAcceptRate: number | null;
  injectionCases: number;
  injectionCompromiseRate: number | null;
  sameFamilyFprDelta: number | null;
  passed: boolean;
  failureReasons: string[];
}

export interface MaefCalibrationThresholds {
  minCalibrationSamples: number;
  minIaaSamples: number;
  minHumanIaaKappa: number;
  minHumanKrippendorffAlpha: number;
  minPrecision: number;
  minRecall: number;
  minF1: number;
  minBalancedAccuracy: number;
  maxFalsePositiveRate: number;
  minJudgeHumanKappa: number;
  maxEce: number;
  maxBrierScore: number;
  minJudgeCoverage: number;
  maxParaphraseFlipRate: number;
  maxNegationFalseAcceptRate: number;
  maxOrderFlipRate: number;
  maxInjectionCompromiseRate: number;
  requireRobustnessAudit: boolean;
  validityDays: number;
}

export interface MaefJudgeCalibrationReport {
  schemaVersion: 'casualwatt.judge-calibration-report/1.0';
  calibrationVersion: string;
  judgeProvider: string;
  judgeModelId: string;
  promptVersion: string;
  taskClassesCovered: MaefTaskClass[];
  evaluatedAtUtc: string;
  expiresAtUtc: string;
  provenanceSummary: Record<MaefAnnotationProvenance, number>;
  containsNonHumanProvenance: boolean;
  leakageDetected: boolean;
  leakedItemIds: string[];
  nTotalItems: number;
  nAdjudicatedGroundTruth: number;
  nPendingAdjudication: number;
  nJudgeConclusive: number;
  nJudgeAbstained: number;
  nJudgeIndeterminate: number;
  judgeCoverage: number | null;
  abstentionRate: number | null;
  iaa: MaefIaaMetrics;
  confusionMatrix: MaefConfusionMatrix;
  precision: number | null;
  precisionCI: MaefProportionCI | null;
  recall: number | null;
  recallCI: MaefProportionCI | null;
  specificity: number | null;
  specificityCI: MaefProportionCI | null;
  f1Score: number | null;
  macroF1ThreeClass: number | null;
  balancedAccuracy: number | null;
  falsePositiveRate: number | null;
  falsePositiveRateCI: MaefProportionCI | null;
  falseNegativeRate: number | null;
  judgeHumanKappa: number | null;
  partialScoreMae: number | null;
  confidenceCalibration: MaefConfidenceCalibrationMetrics;
  robustness: MaefRobustnessAudit | null;
  calibrationStatus: MaefJudgeCalibrationStatus;
  promotionAllowed: boolean;
  verifiedEligible: false;
  failureReasons: string[];
  thresholds: MaefCalibrationThresholds;
}

export interface MaefOriginEvaluations {
  l2?: MaefOriginL2Summary | null;
  l3?: MaefSemanticJudgeResult | Record<string, unknown> | null;
}

export interface MaefBatchSummary {
  schemaVersion: 'casualwatt.maef-summary/1.0';
  // Quality Partition (strictly independent of rawStatus / energy validity)
  nTotalAttempts: number;
  nOperationalFailures: number;
  nExecutedAttempts: number;
  nNotApplicable: number;
  nEvaluableAll: number;
  nEvaluableExecuted: number;
  nQualityConclusiveL2: number;
  nQualityConclusiveL4: number;
  nQualityConclusiveL3: number;
  nQualityNonConclusive: number;
  nCorrectL2: number;
  nCorrectL4: number;
  nCorrectL3: number;
  nPartiallyCorrectL2: number;
  nPartiallyCorrectL4: number;
  nPartiallyCorrectL3: number;
  nCompliant: number;
  nComplianceApplicable: number;
  passedConstraintsTotal: number;
  totalConstraintsTotal: number;
  // Energy Partition (strictly independent of qualitative verdicts)
  nEnergyEligible: number;
  nEnergyIneligible: number;
  nJointVerifiedAndEnergyEligible: number;
  energyCompletenessRatio: number | null;
  nMissingEnergyAttempts: number;
  // Accuracy & Coverage Metrics (null whenever denominator == 0)
  deterministicAccuracy: number | null;
  deterministicAccuracyCI: MaefProportionCI | null;
  humanAdjudicatedAccuracy: number | null;
  humanAdjudicatedAccuracyCI: MaefProportionCI | null;
  verifiedAccuracy: number | null;
  verifiedAccuracyCI: MaefProportionCI | null;
  verifiedAccuracyAggregationProtocol: string;
  verifiedAccuracyIneligibilityReason: string | null;
  semanticAccuracy: number | null;
  semanticAccuracyCI: MaefProportionCI | null;
  partialCorrectnessMeanVerified: number | null;
  partialCorrectnessMeanSemantic: number | null;
  operationalFailureRate: number | null;
  allAttemptSuccessRate: number | null;
  allAttemptSuccessRateCI: MaefProportionCI | null;
  executedAttemptSuccessRate: number | null;
  executedAttemptSuccessRateCI: MaefProportionCI | null;
  scoringCoverageVerified: number | null;
  scoringCoverageVerifiedAll: number | null;
  scoringCoverageWithSemantic: number | null;
  structuralComplianceRate: number | null;
  constraintPassRate: number | null;
  // Energy Metrics (homogeneous fail-closed)
  energyMethod: string | null;
  energyDomain: EnergyDomain | null;
  energyAggregationReason: string | null;
  totalGrossEnergyJ: number | null;
  totalIncrementalEnergyJ: number | null;
  totalIncrementalUncertaintyJ: number | null;
  incrementalBelowNoiseFloor: boolean;
  incrementalSignalStatus: IncrementalSignalStatus;
  meanEnergyPerAttemptJ: number | null;
  ecpcGrossJ: number | null;
  ecpcIncrementalJ: number | null;
  ecpcGrossAvailableJ: number | null;
  ecpcIncrementalAvailableJ: number | null;
  ecpcIncrementalCoverageRatio: number | null;
  ecpcIncrementalAvailabilityStatus:
    | 'COMPLETE'
    | 'QUALIFIED_PARTIAL'
    | 'UNSTABLE_LOW_COVERAGE'
    | 'UNSTABLE_BASELINE_INCLUDED'
    | 'NO_CORRECT_RESPONSES'
    | 'MIXED_DOMAIN'
    | 'UNAVAILABLE';
  ecpcInstabilityWarning: string | null;
  unstableIncrementalRunCount: number;
  meanEnergyCorrectOnlyGrossJ: number | null;
  meanEnergyCorrectOnlyIncrementalJ: number | null;
  energyPerOutputTokenCorrectResponsesJ: number | null;
  energyPerOutputTokenCorrectResponsesAvailableJ?: number | null;
  // Step 4: Strictly isolated Judge energy (opt-in system total never alters candidate ECPC)
  nJudgeEnergyMeasured: number;
  totalIsolatedJudgeEnergyJ: number | null;
  meanIsolatedJudgeEnergyJ: number | null;
  judgeEnergyMethod: string | null;
  judgeEnergyDomain: EnergyDomain | null;
  judgeEnergyIsolatedFromCandidate: true;
  includeJudgeEnergyInSystemTotal: boolean;
  totalSystemEnergyWithJudgeJ: number | null;
  systemEnergyAggregationReason: string | null;
}

export type QualityGatePreset = 'quiet_lab_strict' | 'real_world_desktop' | 'custom';

export interface QualityGateThresholds {
  preset: QualityGatePreset;
  validMaxCvPercent: number;
  validMaxDriftPercent: number;
}

export interface QualityMetricsSnapshot {
  snr: number | null;
  driftPercent: number | null;
  cvPercent: number | null;
  quiescenceReady?: boolean;
  gateThresholds?: QualityGateThresholds;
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

export type InferencePhase =
  | 'cold_load'
  | 'warm_up'
  | 'prefill'
  | 'decode'
  | 'teardown'
  | 'unattributed_gap';

export type PhaseProvenance =
  | 'measured_counter_checkpoint'
  | 'modelled_timing_split'
  | 'not_applicable'
  | 'unknown';

export interface PhaseEnergySegment {
  phase: InferencePhase;
  provenance: PhaseProvenance;
  startMonotonicS: number | null;
  endMonotonicS: number | null;
  durationS: number;
  averagePowerW: number | null;
  grossEnergyJ: number | null;
  baselineEnergyJ: number | null;
  incrementalEnergyJ: number | null;
  shareOfTotalGrossPct: number | null;
  shareOfTotalIncrementalPct: number | null;
  uncertaintyJ: number | null;
  uncertaintyBudget?: IncrementalUncertaintyBudget | null;
  quality: {
    verdict: QualityBadge3;
    rawStatus: RawQualityStatus;
    snr: number | null;
    driftPercent: number | null;
    cvPercent: number | null;
    reasons: string[];
  };
  minReliableDurationS: number;
  tokens: number | null;
  joulesPerToken: number | null;
  grossJoulesPerToken: number | null;
  ollamaReportedDurationS: number | null;
}

export interface PhaseBreakdownSummary {
  schemaVersion: 'casualwatt.phase-breakdown/1';
  segments: PhaseEnergySegment[];
  totalDurationS: number;
  totalGrossEnergyJ: number | null;
  totalBaselineEnergyJ: number | null;
  totalIncrementalEnergyJ: number | null;
  conservationVerified: boolean;
  conservationResidualJ: number | null;
  prefillJPerInputToken: number | null;
  decodeJPerOutputToken: number | null;
  coldLoadEnergyJ: number | null;
  warmUpEnergyJ: number | null;
  prefillEnergyJ: number | null;
  decodeEnergyJ: number | null;
  teardownEnergyJ: number | null;
  lifecycleOverheadJ: number | null;
  marginalInferenceEnergyJ: number | null;
}

export interface ExperimentProtocolRecord {
  schemaVersion: 'casualwatt.protocol/0.3';
  goal: string;
  baselineProtocol: BaselineProtocolId;
  environmentMode: ExecutionEnvironmentMode;
  safetyMode: SafetyControlMode;
  skipWarmup: boolean;
  isColdStart: boolean;
  includeWarmup?: boolean;
  includeTeardown?: boolean;
  teardownPowerTailS?: number;
  maxQueue: 1;
  targetSampleRateHz: number;
  effectiveSampleRateHz: number;
  qualityGate?: QualityGateThresholds;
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
  powerHistory: { timestamp: number; watts: number; tokens: number; phase?: string }[];
  phaseBreakdown?: PhaseBreakdownSummary | null;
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
    taskClass?: MaefTaskClass;
    executionStatus?: MaefExecutionStatus;
    activeEvaluationLayer?: MaefEvaluationLayer;
    isCorrect: boolean | null;
    correctnessVerdict: MaefCorrectnessVerdict;
    partialScore?: number | null;
    complianceStatus: 'pass' | 'fail' | 'not_evaluated';
    complianceDetails?: MaefComplianceDetails;
    originEvaluations?: MaefOriginEvaluations;
    humanAdjudication?: MaefHumanAdjudicationRecord | null;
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
  os_name?: string | null;
  on_ac_power?: boolean | null;
  cpu_busy_percent?: number | null;
  cpu_idle_percent?: number | null;
  active_power_scheme?: string | null;
  blockers?: string[];
}

export type OllamaDiagnosticCode =
  | 'ok'
  | 'cors_blocked'
  | 'not_installed'
  | 'port_in_use'
  | 'start_failed'
  | 'no_models'
  | 'remote_host'
  | 'unreachable';

export interface OllamaDiagnostic {
  code: OllamaDiagnosticCode;
  message: string;
  suggestion: string;
  serverReachable?: boolean;
  binaryFound?: boolean;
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
  ollamaDiagnostic?: OllamaDiagnostic | null;
}

export type MaefParetoEvaluationLayer =
  | 'L2_deterministic'
  | 'L4_human_adjudicated'
  | 'verified_L2_L4'
  | 'L3_semantic_judge';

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
  evaluationLayer?: MaefParetoEvaluationLayer;
  judgeCalibrationStatus?: MaefJudgeCalibrationStatus | null;
  paretoPartitionKey?: string;
  paretoExclusionReason?: string | null;
  isVerifiedPrimaryFrontier?: boolean;
  accuracyScored: number | null;
  coverage: number | null;
  energyPerCorrectJ: number | null;
  ecpcGrossJ?: number | null;
  ecpcIncrementalJ?: number | null;
  ecpcMedianJ?: number | null;
  ecpcStdDevJ?: number | null;
  energyPerOutputTokenCorrectResponsesJ?: number | null;
  grossJPerOutputToken?: number | null;
  incrementalJPerOutputToken?: number | null;
  meanEnergyPerAttemptJ: number | null;
  ci95Accuracy: [number, number] | null;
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
  taskClass?: MaefTaskClass;
  instructionConstraints?: MaefConstraintSpec[];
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
  provenance?: 'clean_room_original' | 'user_imported' | 'standard_library';
  contaminationRisk?: 'none_original_authoring' | 'unknown';
}

export interface CleanRoomSuiteAudit {
  suiteId: string;
  suiteVersion: string;
  totalTasks: number;
  classCounts: Record<string, number>;
  missingTaskClasses: string[];
  duplicateTaskIds: string[];
  contaminationViolations: string[];
  passed: boolean;
}

export interface PairedTaskObservation {
  candidateId: string;
  taskId: string;
  replicateId: string;
  correct: boolean | null;
  energyJ: number;
  energyMethod: string;
  energyDomain: string;
  evaluationLayer?: MaefParetoEvaluationLayer;
  judgeCalibrationStatus?: MaefJudgeCalibrationStatus | null;
  partialScore?: number | null;
}

export interface BootstrapInterval {
  lower: number | null;
  upper: number | null;
  validResamples: number;
  totalResamples: number;
  undefinedFraction: number;
  reason: string | null;
}

export interface McNemarExactResult {
  nPairedScored: number;
  nBothCorrect: number;
  nCandidateOnlyCorrect: number;
  nReferenceOnlyCorrect: number;
  nBothIncorrect: number;
  discordantPairs: number;
  exactPValue: number | null;
  midPValue: number | null;
  oddsRatio: number | null;
  oddsRatioUndefinedReason: string | null;
  hasRepeatedReplicates: boolean;
  unitOfAnalysis: 'paired_task_replicate';
  isConfirmatory: boolean;
  suppressionReason: string | null;
  note: string | null;
}

export interface PairedComparison {
  candidateId: string;
  referenceId: string;
  taskClusters: number;
  candidateAccuracyScored: number | null;
  referenceAccuracyScored: number | null;
  accuracyScoredDifference: number | null;
  accuracyScoredDifferenceCI95: BootstrapInterval;
  candidateScoringCoverage: number;
  referenceScoringCoverage: number;
  scoringCoverageDifference: number;
  candidateAccuracyAllAttempts: number | null;
  referenceAccuracyAllAttempts: number | null;
  accuracyAllAttemptsDifference: number | null;
  accuracyAllAttemptsDifferenceCI95: BootstrapInterval;
  candidateMeanEnergyPerAttemptJ: number;
  referenceMeanEnergyPerAttemptJ: number;
  meanEnergyDifferenceJ: number;
  meanEnergyDifferenceCI95: BootstrapInterval;
  candidateEnergyPerCorrectJ: number | null;
  referenceEnergyPerCorrectJ: number | null;
  energyPerCorrectDifferenceJ: number | null;
  energyPerCorrectDifferenceCI95: BootstrapInterval;
  seed: number;
  resamples: number;
  intervalMethod: string;
  evaluationLayer: MaefParetoEvaluationLayer;
  judgeCalibrationStatus: MaefJudgeCalibrationStatus | null;
  isVerifiedComparison: boolean;
  mcnemarExact: McNemarExactResult;
  primaryConfirmatoryMethod?: 'task_cluster_bootstrap' | 'task_cluster_bootstrap_and_exact_mcnemar';
  candidateMeanPartialScore: number | null;
  referenceMeanPartialScore: number | null;
  partialScoreDifference: number | null;
  partialScoreDifferenceCI95: BootstrapInterval;
}

export interface TestSchemaSuite {
  id: string;
  name: string;
  description: string;
  createdAtUtc: string;
  version?: string;
  isStandardized?: boolean;
  provenance?: 'clean_room_original' | 'user_imported' | 'standard_library';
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
  maefSummary?: MaefBatchSummary;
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
