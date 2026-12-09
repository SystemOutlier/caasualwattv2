export type MudilabStrategyId =
  | 'C0_direct_llm'
  | 'A1_llm_tools_fixed'
  | 'A2_llm_tools_typed'
  | 'B1_py_number_only'
  | 'B2_py_explained'
  | 'B3_py_single_pass';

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
  executionTarget: 'local_ollama' | 'cloud_model' | 'simulator';
  model: string;
  cloudProvider: string | null;
}

export interface MudilabNodeSpec {
  name: string;
  states: string[];
  parents: string[];
}

export interface MudilabNetworkSpec {
  name: string;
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

export interface MudilabSuiteSummary {
  suiteId: string;
  title: string;
  domain: string;
  source: string;
  totalTasks: number;
  certified: boolean;
  baseNetwork: MudilabNetworkSpec;
  perturbedNetwork: MudilabNetworkSpec;
  branchCounts: Record<MudilabBranch, number>;
}

export interface MudilabBenchmarkTask {
  taskId: string;
  query: string;
  ramo: MudilabBranch;
  expectedLabel: string;
  evidence: Record<string, string>;
  intervention: Record<string, string>;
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
}

export interface MudilabSuiteDetail {
  suiteId: string;
  title: string;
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
}

export interface MudilabToolCallRecord {
  caller: 'llm' | 'python';
  name: string;
  args: Record<string, unknown>;
  ok: boolean;
  error?: string;
}

export interface MudilabVerdict {
  labelOk: boolean;
  mappingOk: boolean;
  toolOk: boolean;
  numberOk: boolean;
  decisionOk: boolean | null;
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
  absError: number | null;
  toleranceUsed: number;
  notes: string[];
}

export interface MudilabEvaluatorAuditResponse {
  total: number;
  passed: number;
  allPassed: boolean;
  cases: MudilabEvaluatorAuditCase[];
}

export interface MudilabRunTrace {
  runId: string;
  timestampUtc: string;
  strategyId: MudilabStrategyId;
  track: 'C0' | 'A' | 'B';
  toolCaller: 'none' | 'llm' | 'python';
  suiteId: string;
  networkVariant: 'base' | 'perturbed';
  networkName: string;
  networkSha256: string;
  executionTarget: 'local_ollama' | 'cloud_model' | 'simulator';
  isSimulated: boolean;
  model: string;
  cloudProvider: string | null;
  query: string;
  taskId: string | null;
  ramo: MudilabBranch | null;
  predictedLabel: string;
  predictedInput: Record<string, string>;
  predictedTarget: Record<string, string>;
  adjustments: string[];
  toolCalls: MudilabToolCallRecord[];
  toolResult: Record<string, unknown> | null;
  finalAnswer: string;
  steps: MudilabRunStep[];
  totalLatencyMs: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  energy: {
    grossJ: number;
    incrementalJ: number | null;
    domain: string;
    qualityBadge: 'VALID' | 'UNCERTAIN' | 'UNAVAILABLE';
  };
  verdict: MudilabVerdict | null;
}

export interface MudilabStrategyAggregate {
  groupKey: string;
  model: string;
  executionTarget: 'local_ollama' | 'cloud_model' | 'simulator';
  cloudProvider: string | null;
  tier: 'local_slm' | 'cloud' | 'simulator';
  energyDomain: string;
  strategyId: MudilabStrategyId;
  track: 'C0' | 'A' | 'B';
  toolCaller: 'none' | 'llm' | 'python';
  n: number;
  correct: number;
  accuracy: number;
  ci95: [number, number];
  labelAccuracy: number;
  mappingAccuracy: number;
  toolInvokeRate: number;
  totalEnergyJ: number;
  meanEnergyJ: number;
  ecpcJ: number | null;
  meanLatencyMs: number;
  isOnPareto: boolean;
  deltaAccVsC0: number | null;
  deltaEcpcPctVsC0: number | null;
  byBranch: Record<MudilabBranch, { n: number; correct: number; accuracy: number; ecpcJ: number | null }>;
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
