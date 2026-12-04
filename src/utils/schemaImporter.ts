import {
  TestSchemaSuite,
  TestTaskItem,
  SchemaValidationMode,
  SuiteDomainGroup,
  TaskDifficulty,
  TaskEvaluationMode,
  CodeExecutionSpec,
  NumericValidationSpec,
  JsonExactValidationSpec,
  ExactNormalizedValidationSpec,
  BayesianDistributionSpec
} from '../types';

const CATEGORY_IT_MAP: Record<string, { nameIt: string; domain: SuiteDomainGroup }> = {
  code_generation: { nameIt: 'Generazione Codice', domain: 'coding' },
  mathematical_reasoning: { nameIt: 'Ragionamento Matematico', domain: 'reasoning' },
  information_extraction: { nameIt: 'Estrazione Informazioni', domain: 'data' },
  structured_output: { nameIt: 'Output Strutturato JSON', domain: 'data' },
  reading_comprehension: { nameIt: 'Comprensione del Testo', domain: 'language' },
  logical_reasoning: { nameIt: 'Ragionamento Logico', domain: 'reasoning' },
  instruction_following: { nameIt: 'Rispetto delle Istruzioni', domain: 'instruction' },
  factual_knowledge: { nameIt: 'Conoscenze Fattuali', domain: 'knowledge' },
  text_classification: { nameIt: 'Classificazione Testo', domain: 'knowledge' },
  data_transformation: { nameIt: 'Trasformazione Dati', domain: 'data' },
  summarization: { nameIt: 'Sintesi & Riassunto', domain: 'language' },
  translation: { nameIt: 'Traduzione', domain: 'language' },
  bayesian_inference: { nameIt: 'Inferenza Bayesiana (BN)', domain: 'bayesian' }
};

function prettifyCategory(raw: string): string {
  return raw
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function inferDomainGroup(category: string): SuiteDomainGroup {
  const key = category.toLowerCase().replace(/[\s-]+/g, '_');
  if (CATEGORY_IT_MAP[key]) return CATEGORY_IT_MAP[key].domain;
  if (key.includes('code') || key.includes('python') || key.includes('coding')) return 'coding';
  if (key.includes('math') || key.includes('logic') || key.includes('reason')) return 'reasoning';
  if (key.includes('extract') || key.includes('json') || key.includes('struct') || key.includes('data')) return 'data';
  if (key.includes('read') || key.includes('summar') || key.includes('translat') || key.includes('lang')) return 'language';
  if (key.includes('instruct') || key.includes('robust')) return 'instruction';
  if (key.includes('bayes')) return 'bayesian';
  if (key.includes('know') || key.includes('classif') || key.includes('fact')) return 'knowledge';
  return 'all';
}

export function normalizeImportedTask(obj: any, idx: number): TestTaskItem {
  const id = String(obj.id || obj.task_id || `imp-${idx + 1}`);
  const rawCategory = String(obj.category || 'Imported');
  const catMeta = CATEGORY_IT_MAP[rawCategory.toLowerCase().replace(/[\s-]+/g, '_')];
  const category = catMeta ? prettifyCategory(rawCategory) : rawCategory;
  const categoryIt = String(obj.categoryIt || catMeta?.nameIt || category);
  const domainGroup = (obj.domainGroup as SuiteDomainGroup) || inferDomainGroup(rawCategory);

  const difficulty: TaskDifficulty | undefined =
    obj.difficulty === 'easy' || obj.difficulty === 'medium' || obj.difficulty === 'hard'
      ? obj.difficulty
      : undefined;

  const evalObj = obj.evaluation && typeof obj.evaluation === 'object' ? obj.evaluation : null;
  const rawValidation =
    (evalObj?.validation && typeof evalObj.validation === 'object' ? evalObj.validation : null) ||
    (obj.validation && typeof obj.validation === 'object' ? obj.validation : null);

  const evaluationMode: TaskEvaluationMode | undefined =
    evalObj?.mode === 'ground_truth' || evalObj?.mode === 'reference_free' || evalObj?.mode === 'hybrid'
      ? evalObj.mode
      : obj.evaluation_mode === 'ground_truth' || obj.evaluation_mode === 'reference_free' || obj.evaluation_mode === 'hybrid'
        ? obj.evaluation_mode
        : obj.ground_truth !== undefined || obj.expected_output !== undefined || rawValidation?.expected !== undefined
          ? 'ground_truth'
          : undefined;

  let validationMode: SchemaValidationMode = 'non_empty';
  let requiredJsonKeys: string[] | undefined;
  let regexPattern: string | undefined;
  let regexFlags: string | undefined;
  let expectedSubstring: string | undefined;
  let expectedExact: string | undefined;
  let expectedGroundTruth: string | undefined;
  let expectedOutput: unknown = obj.expected_output !== undefined ? obj.expected_output : obj.ground_truth;
  let numericSpec: NumericValidationSpec | undefined;
  let jsonExactSpec: JsonExactValidationSpec | undefined;
  let exactNormalizedSpec: ExactNormalizedValidationSpec | undefined;
  let codeExecutionSpec: CodeExecutionSpec | undefined;
  let bayesianSpec: BayesianDistributionSpec | undefined;

  if (obj.validationMode) {
    validationMode = obj.validationMode;
    requiredJsonKeys = obj.requiredJsonKeys;
    regexPattern = obj.regexPattern;
    regexFlags = obj.regexFlags;
    expectedSubstring = obj.expectedSubstring;
    expectedExact = obj.expectedExact;
    expectedGroundTruth = obj.expectedGroundTruth;
    numericSpec = obj.numericSpec;
    jsonExactSpec = obj.jsonExactSpec;
    exactNormalizedSpec = obj.exactNormalizedSpec;
    codeExecutionSpec = obj.codeExecutionSpec;
    bayesianSpec = obj.bayesianSpec;
  } else if (rawValidation && typeof rawValidation.type === 'string') {
    const vType = rawValidation.type;
    if (vType === 'code_execution') {
      validationMode = 'code_execution';
      codeExecutionSpec = {
        language: 'python',
        entryPoint: String(rawValidation.entry_point || 'solve'),
        tests: Array.isArray(rawValidation.tests)
          ? rawValidation.tests.map((tc: any) => ({
              input: Array.isArray(tc.input) ? tc.input : [tc.input],
              expectedOutput: tc.expected_output,
              expectedException: tc.expected_exception
            }))
          : []
      };
    } else if (vType === 'numeric') {
      validationMode = 'numeric';
      const expNum = Number(rawValidation.expected ?? expectedOutput);
      numericSpec = {
        expected: expNum,
        absoluteTolerance: typeof rawValidation.absolute_tolerance === 'number' ? rawValidation.absolute_tolerance : 0.01,
        relativeTolerance: typeof rawValidation.relative_tolerance === 'number' ? rawValidation.relative_tolerance : 0,
        unit: typeof rawValidation.unit === 'string' ? rawValidation.unit : undefined
      };
      expectedGroundTruth = Number.isFinite(expNum) ? String(expNum) : undefined;
    } else if (vType === 'json_exact') {
      validationMode = 'json_exact';
      const expObj = rawValidation.expected !== undefined ? rawValidation.expected : expectedOutput;
      jsonExactSpec = {
        expected: expObj,
        ignoreObjectKeyOrder: rawValidation.ignore_object_key_order !== false,
        numericAbsoluteTolerance:
          typeof rawValidation.numeric_absolute_tolerance === 'number'
            ? rawValidation.numeric_absolute_tolerance
            : 1e-6
      };
      expectedOutput = expObj;
    } else if (vType === 'exact_normalized') {
      validationMode = 'exact_normalized';
      const expStr = String(rawValidation.expected ?? expectedOutput ?? '');
      const normList = Array.isArray(rawValidation.normalization)
        ? rawValidation.normalization
        : ['trim', 'collapse_whitespace'];
      exactNormalizedSpec = {
        expected: expStr,
        normalization: normList
      };
      expectedGroundTruth = expStr;
    } else if (vType === 'exact') {
      validationMode = 'exact';
      const expStr = String(rawValidation.expected ?? expectedOutput ?? '');
      expectedExact = expStr;
      expectedGroundTruth = expStr;
    } else if (vType === 'regex') {
      validationMode = 'regex';
      regexPattern = String(rawValidation.pattern || rawValidation.value || '');
      if (Array.isArray(rawValidation.flags)) {
        regexFlags = rawValidation.flags.join('');
      } else if (typeof rawValidation.flags === 'string') {
        regexFlags = rawValidation.flags;
      } else {
        regexFlags = '';
      }
      if (expectedOutput !== undefined) {
        expectedGroundTruth = String(expectedOutput);
      }
    } else if (vType === 'json_keys') {
      validationMode = 'json_keys';
      requiredJsonKeys = Array.isArray(rawValidation.required_keys)
        ? rawValidation.required_keys.map(String)
        : typeof rawValidation.value === 'string'
          ? rawValidation.value.split(',').map((s: string) => s.trim()).filter(Boolean)
          : [];
    } else if (vType === 'substring') {
      validationMode = 'substring';
      expectedSubstring = String(rawValidation.value ?? expectedOutput ?? '');
    } else if (vType === 'bayesian_distribution') {
      validationMode = 'bayesian_distribution';
      const expProbs = rawValidation.expected_probabilities || expectedOutput || {};
      const states = Array.isArray(rawValidation.states)
        ? rawValidation.states.map(String)
        : Object.keys(expProbs);
      bayesianSpec = {
        variable: String(rawValidation.variable || id),
        states,
        expectedProbabilities: expProbs,
        tolerance: typeof rawValidation.tolerance === 'number' ? rawValidation.tolerance : 0.0001,
        evidenceSummary: typeof rawValidation.evidence_summary === 'string' ? rawValidation.evidence_summary : undefined,
        experimentalMode: rawValidation.experimental_mode === 'bayesian_tool_use' ? 'bayesian_tool_use' : 'bayesian_reasoning',
        cptVerified: Boolean(rawValidation.cpt_verified)
      };
    }
  } else {
    const rules = Array.isArray(obj.validation_rules) ? obj.validation_rules : [];
    const firstRule = rules[0] || {};
    if (firstRule.kind === 'json_keys') {
      validationMode = 'json_keys';
      requiredJsonKeys = String(firstRule.value || '').split(',').map((s: string) => s.trim()).filter(Boolean);
    } else if (firstRule.kind === 'regex') {
      validationMode = 'regex';
      regexPattern = String(firstRule.value || '');
    } else if (firstRule.kind === 'substring') {
      validationMode = 'substring';
      expectedSubstring = String(firstRule.value || '');
    }
  }

  return {
    id,
    category,
    categoryIt,
    domainGroup,
    difficulty,
    language: typeof obj.language === 'string' ? obj.language : undefined,
    evaluationMode,
    tags: Array.isArray(obj.tags) ? obj.tags.map(String) : undefined,
    name: String(obj.name || (obj.task_id ? `${obj.task_id}` : `Imported Task ${idx + 1}`)),
    prompt: String(obj.prompt || ''),
    validationMode,
    requiredJsonKeys,
    regexPattern,
    regexFlags,
    expectedSubstring,
    expectedExact,
    expectedGroundTruth,
    expectedOutput,
    numericSpec,
    jsonExactSpec,
    exactNormalizedSpec,
    codeExecutionSpec,
    bayesianSpec,
    // Evaluator-only: stored separately and NEVER included in task.prompt
    referenceSolutionEvaluatorOnly:
      typeof obj.reference_solution === 'string' ? obj.reference_solution : undefined,
    minLength: typeof obj.minLength === 'number' ? obj.minLength : undefined
  };
}

export function parseImportedBenchmarkDocument(rawText: string, fileName: string): TestSchemaSuite | null {
  const defaultName = fileName.replace(/\.(json|jsonl)$/i, '');

  if (fileName.toLowerCase().endsWith('.jsonl')) {
    const lines = rawText.split('\n').map(l => l.trim()).filter(Boolean);
    const tasks = lines.map((line, idx) => normalizeImportedTask(JSON.parse(line), idx));
    if (tasks.length === 0) return null;
    return {
      id: `imported-${Date.now().toString(36)}`,
      name: defaultName,
      description: `Imported ${tasks.length} task(s) from ${fileName}`,
      createdAtUtc: new Date().toISOString(),
      version: '1.0.0',
      isStandardized: false,
      tasks
    };
  }

  const parsed = JSON.parse(rawText);
  if (Array.isArray(parsed)) {
    const tasks = parsed.map((obj, idx) => normalizeImportedTask(obj, idx));
    if (tasks.length === 0) return null;
    return {
      id: `imported-${Date.now().toString(36)}`,
      name: defaultName,
      description: `Imported ${tasks.length} task(s) from ${fileName}`,
      createdAtUtc: new Date().toISOString(),
      version: '1.0.0',
      isStandardized: false,
      tasks
    };
  }

  if (parsed && Array.isArray(parsed.tasks)) {
    const tasks = parsed.tasks.map((obj: any, idx: number) => normalizeImportedTask(obj, idx));
    if (tasks.length === 0) return null;
    const suiteName = String(parsed.schema_name || parsed.name || defaultName);
    const suiteId = parsed.schema_id ? String(parsed.schema_id) : `imported-${Date.now().toString(36)}`;
    return {
      id: suiteId,
      name: suiteName,
      description: String(parsed.description || `Imported ${tasks.length} task(s) from ${fileName}`),
      createdAtUtc: new Date().toISOString(),
      version: typeof parsed.schema_version === 'string' ? parsed.schema_version : '1.0.0',
      isStandardized: parsed.benchmark_type === 'custom_reproducible_suite',
      evaluationMode: 'ground_truth',
      executionConfig: parsed.execution
        ? {
            repetitions: typeof parsed.execution.repetitions === 'number' ? parsed.execution.repetitions : undefined,
            temperature: typeof parsed.execution.temperature === 'number' ? parsed.execution.temperature : undefined,
            timeoutSeconds:
              typeof parsed.execution.timeout_seconds_per_task === 'number'
                ? parsed.execution.timeout_seconds_per_task
                : undefined
          }
        : undefined,
      tasks
    };
  }

  return null;
}
