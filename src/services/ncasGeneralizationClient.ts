export type GeneralizationSuiteType = 'scm_continuous' | 'smt_constraints';
export type GeneralizationStrategyId =
  | 'C0_direct_llm'
  | 'B3_py_single_pass'
  | 'B5_py_constrained_verified';

export interface GeneralizationTaskBase {
  taskId: string;
  stemId: string;
  variant: 'base' | 'perturbed' | 'isomorphic';
  split: 'dev' | 'held-out';
  difficulty: string;
  query: string;
}

export interface ScmTask extends GeneralizationTaskBase {
  scmId: string;
  ramo: string;
  expectedLabel: string;
  targetVar: string;
  expectedValue?: number | null;
  expectedDecision?: string | null;
  oracleMethod: string;
}

export interface SmtTask extends GeneralizationTaskBase {
  problemId: string;
  domain: string;
  queryType: string;
  expectedStatus: 'SAT' | 'UNSAT';
  expectedDecision: string;
  expectedObjective?: number | null;
  oracleBackend: string;
}

export interface GeneralizationCatalogResponse {
  capabilities: {
    hasZ3: boolean;
    smtBackend: string;
    scmBackend: string;
  };
  scm: {
    suiteId: string;
    title: string;
    oracleVersion: string;
    summary: { totalTasks: number; devTasks: number; heldOutTasks: number; modelsCount: number };
    models: Record<'base' | 'perturbed', Record<string, unknown>>;
    tasks: ScmTask[];
  };
  smt: {
    suiteId: string;
    title: string;
    oracleVersion: string;
    summary: { totalTasks: number; devTasks: number; heldOutTasks: number; problemsCount: number };
    problems: Record<'base' | 'isomorphic', Record<string, unknown>>;
    tasks: SmtTask[];
  };
}

export interface GeneralizationRunReport {
  suiteType: GeneralizationSuiteType;
  suiteId: string;
  oracleVersion: string;
  model: string;
  backend: 'ollama' | 'llamacpp';
  split: string;
  variant: string;
  savedPath?: string;
  strategies: GeneralizationStrategyId[];
  summaryByStrategy: Record<
    string,
    {
      n: number;
      correct: number;
      accuracy: number;
      meanLatencyMs: number;
      totalEnergyJ: number | null;
      ecpcJoulesPerCorrect: number | null;
      repairsTotal: number;
      byVariant: Record<string, { n: number; correct: number; accuracy: number }>;
    }
  >;
  pairwiseMcNemar: Array<{
    strategyA: string;
    strategyB: string;
    nPaired: number;
    aOnlyCorrect: number;
    bOnlyCorrect: number;
    pValueExact: number;
  }>;
  runs: Array<{
    taskId: string;
    strategyId: string;
    variant: string;
    split: string;
    latencyMs: number;
    energyJoules: number | null;
    repairs: number;
    verdict: {
      overall_correct: boolean;
      failure_category: string;
      extracted_value?: unknown;
      expected_value?: unknown;
      extracted_status?: string | null;
      expected_status?: string;
      notes?: string[];
    };
  }>;
}

export async function fetchGeneralizationCatalog(): Promise<GeneralizationCatalogResponse> {
  const resp = await fetch('/api/ncas-generalization/catalog');
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${resp.status}`);
  }
  return (await resp.json()) as GeneralizationCatalogResponse;
}

export async function probeGeneralizationTask(
  suiteType: GeneralizationSuiteType,
  taskId: string
): Promise<Record<string, unknown>> {
  const resp = await fetch('/api/ncas-generalization/probe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ suiteType, taskId })
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${resp.status}`);
  }
  return (await resp.json()) as Record<string, unknown>;
}

export async function runGeneralizationCampaign(params: {
  suiteType: GeneralizationSuiteType;
  strategies: GeneralizationStrategyId[];
  model: string;
  backend: 'ollama' | 'llamacpp';
  host: string;
  split: 'dev' | 'held-out' | 'all';
  variant: 'base' | 'perturbed' | 'isomorphic' | 'all';
  limit?: number;
  noThink?: boolean;
  useBridge?: boolean;
}): Promise<GeneralizationRunReport> {
  const resp = await fetch('/api/ncas-generalization/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params)
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${resp.status}`);
  }
  return (await resp.json()) as GeneralizationRunReport;
}

export interface SavedGeneralizationResultInfo {
  fileName: string;
  path: string;
  sizeBytes: number;
  updatedAt: string;
}

export async function listSavedGeneralizationResults(): Promise<SavedGeneralizationResultInfo[]> {
  const resp = await fetch('/api/ncas-generalization/results');
  if (!resp.ok) return [];
  const data = (await resp.json()) as { results?: SavedGeneralizationResultInfo[] };
  return Array.isArray(data.results) ? data.results : [];
}

export async function loadSavedGeneralizationResult(fileName: string): Promise<GeneralizationRunReport> {
  const resp = await fetch(`/api/ncas-generalization/results/${encodeURIComponent(fileName)}`);
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${resp.status}`);
  }
  return (await resp.json()) as GeneralizationRunReport;
}
