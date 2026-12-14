export type MudilabStrategyId =
  | 'C0_direct_llm'
  | 'A1_llm_tools_fixed'
  | 'A2_llm_tools_typed'
  | 'B1_py_number_only'
  | 'B2_py_explained'
  | 'B3_py_single_pass'
  | 'B4_py_pgmpy_codegen'
  | 'B5_py_constrained_verified'
  | 'B6_py_energy_cascade';

export type MudilabBranch = 'cond_prob' | 'inter' | 'coherence' | 'counterfactual';

export interface MudilabStrategySpec {
  id: MudilabStrategyId;
  track: 'C0' | 'A' | 'B';
  toolCaller: 'none' | 'llm' | 'python';
  shortLabel: string;
  title: string;
  description: string;
  llmSteps: string;
}

export interface MudilabModelTarget {
  key: string;
  label: string;
  tier: 'local_slm' | 'cloud' | 'simulator';
  executionTarget: 'local_ollama' | 'local_llamacpp' | 'cloud_model' | 'simulator';
  model: string;
  cloudProvider: string | null;
}

export interface MudilabNodeSpec {
  name: string;
  states: string[];
  parents: string[];
}

export type MudilabTriStateStatus = 'PASS' | 'FAIL' | 'NOT_APPLICABLE';

export type MudilabToolInvocationMode =
  | 'none'
  | 'native_tool_call'
  | 'json_emulated_tool_call'
  | 'python_orchestrated_call'
  | 'python_codegen_sandbox'
  | 'python_constrained_verified';

export interface MudilabNetworkSpec {
  name: string;
  bifHeaderName?: string;
  path: string;
  sha256: string;
  nodeCount: number;
  arcCount: number;
  status: 'CERTIFIED' | 'NEEDS_REVIEW';
  isAcyclic: boolean;
  cptValid: boolean;
  issues: string[];
  engineBackend: 'pyagrum' | 'exact_ve';
  nodes: MudilabNodeSpec[];
  arcs: Array<{ from: string; to: string }>;
  compactDescription: string;
}

export type MudilabDifficulty = 'L1_easy' | 'L2_medium' | 'L3_hard';

export interface MudilabSuiteSummary {
  suiteId: string;
  title: string;
  domain: string;
  source: string;
  totalTasks: number;
  certified: boolean;
  benchmarkSha256?: string;
  baseNetwork: MudilabNetworkSpec;
  perturbedNetwork: MudilabNetworkSpec;
  branchCounts: Record<MudilabBranch, number>;
  difficultyCounts?: Record<MudilabDifficulty, number>;
}

export interface MudilabBenchmarkTask {
  taskId: string;
  query: string;
  ramo: MudilabBranch;
  expectedLabel: string;
  evidence: Record<string, string>;
  intervention: Record<string, string>;
  contrastState?: string | null;
  targetVariable: string;
  targetState: string;
  expectedProbability: number | null;
  expectedLower: number | null;
  expectedUpper: number | null;
  expectedDecision: string | null;
  networkVariant: 'base' | 'perturbed';
  networkSha256: string;
  split: 'dev' | 'held-out' | string;
  oracleMethod: string;
  difficulty?: MudilabDifficulty;
  difficultyLabel?: string;
  difficultyScore?: number;
  difficultyReasons?: string[];
}

export interface MudilabSuiteDetail {
  suiteId: string;
  title: string;
  oracleVersion?: string;
  benchmarkSha256?: string;
  difficultyCounts?: Record<MudilabDifficulty, number>;
  baseNetwork: MudilabNetworkSpec;
  perturbedNetwork: MudilabNetworkSpec;
  tasks: MudilabBenchmarkTask[];
}

export interface OriginalBugRecord {
  id: string;
  file: string;
  lines: string;
  category: string;
  severity: 'bloccante' | 'critica' | 'alta';
  status: 'risolto';
  symptom: string;
  rootCause: string;
  fixApplied: string;
  regressionTest: string;
}

export interface Historical321Audit {
  source: string;
  variant: string;
  model: string;
  totalRuns: number;
  totalCorrect: number;
  overallAccuracy: number;
  overallEcpcJ: number;
  totalEnergyApproxJ: number;
  splits: Array<{ split: string; n: number; correct: number; accuracy: number; ecpcJ: number }>;
  branches: Array<{ branch: MudilabBranch; n: number; correct: number; accuracy: number; ecpcJ: number }>;
  phaseAccuracy: {
    classification: { ok: number; total: number };
    translation: { ok: number; total: number };
    calculatorGivenMapping: { ok: number; total: number };
  };
  failureTaxonomyAll321: Array<{ category: string; count: number; sharePct: number }>;
  failureTaxonomyHeldOut163: Array<{ category: string; count: number; sharePct: number }>;
  evaluatorDiscrepancy: {
    publishedCorrect: number;
    hardenedPassiCorrect: number;
    gapRows: number;
    explanation: string;
  };
}

export interface MudilabOverviewResponse {
  engineBackend: 'pyagrum' | 'exact_ve';
  hasPyAgrum: boolean;
  oracleVersion?: string;
  suites: MudilabSuiteSummary[];
  strategies: MudilabStrategySpec[];
  originalBugAudit: OriginalBugRecord[];
  historical321Audit: Historical321Audit;
  bugLogMarkdown: string;
  thesisReportMarkdown: string;
}

export interface MudilabRunStep {
  name: string;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  outputPreview: string;
  doneReason?: string | null;
  evalCount?: number | null;
  toolInvocationMode?: MudilabToolInvocationMode;
}

export interface MudilabToolCallRecord {
  caller: 'llm' | 'python';
  name: string;
  args: Record<string, unknown>;
  ok: boolean;
  error?: string;
  invocationMode?: MudilabToolInvocationMode;
  rawToolCall?: unknown;
}

export interface MudilabVerdict {
  labelOk: boolean | null;
  mappingOk: boolean | null;
  toolOk: boolean | null;
  numberOk: boolean;
  decisionOk: boolean | null;
  labelStatus?: MudilabTriStateStatus;
  mappingStatus?: MudilabTriStateStatus;
  toolStatus?: MudilabTriStateStatus;
  numberStatus?: MudilabTriStateStatus;
  decisionStatus?: MudilabTriStateStatus;
  overallCorrect: boolean;
  failureCategory: string;
  absError: number | null;
  notes: string[];
  evaluationMode?: 'tool_assisted' | 'direct_no_tool' | string;
  extractedProbability?: number | null;
  extractedLower?: number | null;
  extractedUpper?: number | null;
  extractedDecision?: string | null;
  expectedSummary?: string;
  toleranceUsed?: number;
  oracleVersion?: string;
}

export interface MudilabEvaluatorAuditCase {
  id: string;
  title: string;
  passed: boolean;
  expectedCorrect: boolean;
  actualCorrect: boolean;
  expectedCategory: string;
  actualCategory: string;
  evaluationMode: string;
  expectedSummary: string;
  extractedProbability: number | null;
  extractedLower: number | null;
  extractedUpper: number | null;
  extractedDecision: string | null;
  labelStatus?: MudilabTriStateStatus;
  mappingStatus?: MudilabTriStateStatus;
  toolStatus?: MudilabTriStateStatus;
  absError: number | null;
  toleranceUsed: number;
  oracleVersion?: string;
  notes: string[];
}

export interface MudilabEvaluatorAuditResponse {
  total: number;
  passed: number;
  allPassed: boolean;
  oracleVersion?: string;
  cases: MudilabEvaluatorAuditCase[];
}

export type MudilabExecutionStatus = 'COMPLETED' | 'FAILED_BEFORE_INFERENCE' | 'PARTIAL';
export type MudilabScoringStatus = 'SCORED' | 'NOT_SCORED';

export interface MudilabEnergyTelemetry {
  grossJ: number | null;
  incrementalJ: number | null;
  domain: string | null;
  qualityBadge: 'VALID' | 'UNCERTAIN' | 'UNAVAILABLE';
  sessionId?: string | null;
  method?: string | null;
  counterId?: string | null;
  rawStatus?: string | null;
  qualityVerdict?: string | null;
  reasons?: string[];
  baselinePowerW?: number | null;
  baselineUncertaintyW?: number | null;
  preMedianW?: number | null;
  postMedianW?: number | null;
  preCvPercent?: number | null;
  postCvPercent?: number | null;
  driftPercent?: number | null;
  snr?: number | null;
  uncertaintyBudget?: Record<string, unknown> | null;
  provenance?: Record<string, unknown> | null;
}

export interface MudilabRunTrace {
  runId: string;
  timestampUtc: string;
  executionStatus?: MudilabExecutionStatus;
  scoringStatus?: MudilabScoringStatus;
  errorReason?: string | null;
  strategyId: MudilabStrategyId;
  track: 'C0' | 'A' | 'B';
  toolCaller: 'none' | 'llm' | 'python';
  toolInvocationMode?: MudilabToolInvocationMode;
  rawToolCalls?: unknown[];
  oracleVersion?: string;
  benchmarkSha256?: string;
  suiteId: string;
  networkVariant: 'base' | 'perturbed';
  networkName: string;
  networkSha256: string;
  executionTarget: 'local_ollama' | 'local_llamacpp' | 'cloud_model' | 'simulator';
  isSimulated: boolean;
  model: string;
  cloudProvider: string | null;
  query: string;
  taskId: string | null;
  ramo: MudilabBranch | null;
  difficulty?: MudilabDifficulty | null;
  difficultyLabel?: string | null;
  difficultyScore?: number | null;
  predictedLabel: string;
  predictedInput: Record<string, string>;
  predictedTarget: Record<string, string>;
  adjustments: string[];
  toolCalls: MudilabToolCallRecord[];
  toolResult: Record<string, unknown> | null;
  finalAnswer: string;
  steps: MudilabRunStep[];
  generatedCode?: string;
  codegenEngine?: string;
  reasoningSummary?: string;
  semanticWarnings?: string[];
  cascadeEscalated?: boolean;
  cascadeEscalationModel?: string;
  totalLatencyMs: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  energy: MudilabEnergyTelemetry;
  verdict: MudilabVerdict | null;
}

export interface MudilabStrategyAggregate {
  groupKey: string;
  model: string;
  executionTarget: 'local_ollama' | 'local_llamacpp' | 'cloud_model' | 'simulator';
  cloudProvider: string | null;
  tier: 'local_slm' | 'cloud' | 'simulator';
  energyDomain: string;
  strategyId: MudilabStrategyId;
  track: 'C0' | 'A' | 'B';
  toolCaller: 'none' | 'llm' | 'python';
  n: number;
  totalAttempts?: number;
  completedCount?: number;
  failedBeforeInferenceCount?: number;
  partialCount?: number;
  scoredCount?: number;
  notScoredCount?: number;
  operationalErrorRate?: number;
  correct: number;
  accuracy: number;
  accuracyScored?: number | null;
  ci95: [number, number] | null;
  labelAccuracy: number | null;
  labelEvaluatedCount: number;
  mappingAccuracy: number | null;
  mappingEvaluatedCount: number;
  toolInvokeRate: number;
  toolAttemptRate: number;
  toolSuccessRate: number;
  nativeToolInvokeRate: number;
  jsonEmulatedToolInvokeRate: number;
  totalEnergyJ: number | null;
  meanEnergyJ: number | null;
  ecpcJ: number | null;
  allRunsMeanEnergyJ: number | null;
  allRunsEcpcJ: number | null;
  measuredEnergyCount?: number;
  measuredEnergyCoverage?: number;
  meanIncrementalEnergyJ?: number | null;
  ecpcIncrementalJ?: number | null;
  correctOnlyMeanGrossJ?: number | null;
  correctOnlyMeanIncrementalJ?: number | null;
  grossJPerOutputToken?: number | null;
  incrementalJPerOutputToken?: number | null;
  validEnergyCount: number;
  validEnergyCoverage: number;
  validCorrectCount: number;
  validTotalEnergyJ: number;
  validMeanEnergyJ: number | null;
  validEcpcJ: number | null;
  meanLatencyMs: number | null;
  medianLatencyMs?: number | null;
  p95LatencyMs?: number | null;
  isOnPareto: boolean;
  deltaAccVsC0: number | null;
  deltaEcpcPctVsC0: number | null;
  byBranch: Record<
    MudilabBranch,
    {
      n: number;
      correct: number;
      accuracy: number;
      ecpcJ: number | null;
      validEnergyCount: number;
      validEnergyCoverage: number;
      validEcpcJ: number | null;
    }
  >;
  failures: Record<string, number>;
}

export interface MudilabCertifyResponse {
  ok: boolean;
  error?: string;
  certification?: {
    networkName: string;
    sha256: string;
    nodeCount: number;
    arcCount: number;
    isAcyclic: boolean;
    cptValid: boolean;
    status: 'CERTIFIED' | 'NEEDS_REVIEW';
    issues: string[];
    engineBackend: string;
  };
  nodes?: MudilabNodeSpec[];
  arcs?: Array<{ from: string; to: string }>;
  saved?: boolean;
  suiteId?: string;
  generatedTasksCount?: number;
  csvIssues?: string[];
  sampleTasks?: Array<Record<string, unknown>>;
}
