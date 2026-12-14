import type {
  MudilabBenchmarkTask,
  MudilabBranch,
  MudilabCertifyResponse,
  MudilabEnergyTelemetry,
  MudilabEvaluatorAuditResponse,
  MudilabOverviewResponse,
  MudilabRunTrace,
  MudilabStrategyAggregate,
  MudilabStrategyId,
  MudilabSuiteDetail,
  MudilabToolInvocationMode,
  MudilabTriStateStatus,
  MudilabVerdict
} from '../types/mudilab';

export async function fetchMudilabOverview(): Promise<MudilabOverviewResponse> {
  const resp = await fetch('/api/mudilab/overview');
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(String((err as Record<string, unknown>).error || `HTTP ${resp.status}`));
  }
  return (await resp.json()) as MudilabOverviewResponse;
}

const browserSuiteCache = new Map<string, MudilabSuiteDetail>();

export async function fetchMudilabSuite(suiteId: string): Promise<MudilabSuiteDetail> {
  const cached = browserSuiteCache.get(suiteId);
  if (cached) return cached;
  const resp = await fetch(`/api/mudilab/suite/${encodeURIComponent(suiteId)}`);
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(String((err as Record<string, unknown>).error || `HTTP ${resp.status}`));
  }
  const detail = (await resp.json()) as MudilabSuiteDetail;
  browserSuiteCache.set(suiteId, detail);
  return detail;
}

export async function probeMudilabOracle(params: {
  suiteId: string;
  networkVariant: 'base' | 'perturbed';
  label: string;
  inputVars: Record<string, string>;
  outputVar: string;
  outputVal: string;
}): Promise<Record<string, unknown>> {
  const resp = await fetch('/api/mudilab/probe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params)
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(String((err as Record<string, unknown>).error || `HTTP ${resp.status}`));
  }
  return (await resp.json()) as Record<string, unknown>;
}

export async function certifyExternalDataset(params: {
  suiteName: string;
  bifText: string;
  csvText?: string | null;
  save: boolean;
}): Promise<MudilabCertifyResponse> {
  const resp = await fetch('/api/mudilab/certify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params)
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(String((err as Record<string, unknown>).error || `HTTP ${resp.status}`));
  }
  if (params.save) browserSuiteCache.clear();
  return (await resp.json()) as MudilabCertifyResponse;
}

const BROWSER_CLASSIFIER_SYSTEM = `Classify the causal inference query into EXACTLY ONE of these 4 labels:
- backward_reasoning: conditional/posterior probability P(Y=y | X=x) from observed facts (no intervention/do).
- intervention: causal effect P(Y=y | do(X=x)) when we actively set, force, mandate, or intervene on X.
- coherence: checking if multiple observations are compatible/coherent with a target state.
- counterfactual: probability bounds of a counterfactual "what would have happened if..." or "had X been...".
Reply ONLY with the single label word.`;

const BROWSER_DISAMBIGUATION_RULES = `Mapping rules:
- Use ONLY exact variable names and exact state names listed in the network description.
- Never invent natural-language numbers like "fifty thousand dollars"; use the exact canonical state (e.g. "FiftyThou").
- For Insurance network: distinguish Age vs VehicleYear, ThisCarCost vs CarValue vs OtherCarCost, MedCost vs ILiCost vs PropCost, MakeModel vs DrivingSkill vs DrivQuality.`;

function buildBrowserB5ConstrainedPrompt(compactDesc: string, linkingBlock: string, query: string): string {
  return `${BROWSER_CLASSIFIER_SYSTEM}

CANDIDATE NODES LINKED TO THIS QUERY (prefer these when semantically matching, full catalog below):
${linkingBlock || '(use full catalog below)'}

FULL NETWORK CATALOG:
${compactDesc}

${BROWSER_DISAMBIGUATION_RULES}
- COUNTERFACTUAL CONVENTION (Tian-Pearl / Li-Pearl 2024 PNS): For queries like "We observed that X=x and Y=y. What would P(Y=y) be if the world had been such that X=x'?" or "(Tian-Pearl / Li-Pearl) PNS bounds that X=x (rather than X=x')", put the OBSERVED/PRIMARY state X=x in "input_pairs" (NEVER the alternative state x'). For non-binary causes (3+ states), ALSO include "contrast_state": "<ExactAlternativeStateName>".
- Include ALL observed/intervened clauses from the query in "input_pairs" (e.g. "given that A and that B" -> 2 entries).
- Map "good student" / "not a good student" strictly to GoodStudent ("True"/"False"), NOT DrivingSkill.

Return ONLY valid JSON matching this EXACT key order (put "reasoning" FIRST):
{"reasoning": "<1-2 concise sentences mapping each query clause to its exact BIF node & state>", "label": "<backward_reasoning|intervention|coherence|counterfactual>", "input_pairs": [{"var": "<ExactNodeName>", "state": "<ExactStateName>"}], "target_var": "<ExactTargetNodeName>", "target_state": "<ExactTargetStateName>", "contrast_state": "<ExactAlternativeStateNameOrEmpty>"}

Query: ${query}`;
}

function buildBrowserB4CodegenPrompt(compactDesc: string, query: string): string {
  return `You are a Python causal inference code generator working with certified Bayesian Network (.bif) files.
Write a short, self-contained Python script using \`mudilab_pgmpy_helper\` (or \`pgmpy.readwrite.BIFReader\`, \`pgmpy.inference.VariableElimination\`, \`pgmpy.inference.CausalInference\`) to answer the causal query EXACTLY.

Network catalog:
${compactDesc}

${BROWSER_DISAMBIGUATION_RULES}

Choose the EXACT helper function matching the Pearl causal branch of the query:
1. Conditional probability P(Y=y | X=x) -> \`compute_cond_prob(model, target_var, target_state, evidence_dict)\`
2. Intervention P(Y=y | do(X=x)) -> \`compute_intervention(model, target_var, target_state, do_dict)\`
3. Coherence check (evidence compatibility >= 0.60) -> \`compute_coherence(model, target_var, target_state, evidence_dict)\`
4. Counterfactual Tian-Pearl / Li-Pearl PNS bounds -> \`compute_counterfactual_pns(model, target_var, target_state, cause_var, cause_state, alt_cause_state=None)\` — IMPORTANT: ALWAYS pass the OBSERVED/PRIMARY state as \`cause_state\` (NEVER the hypothetical flipped state), and for non-binary causes (3+ states) pass \`alt_cause_state="x'"\` matching "(rather than X=x')". Do NOT pass \`factual_cause_state\` or \`factual_target_state\`.

Template (adapt variables/states/branch strictly to the query):
\`\`\`python
from mudilab_pgmpy_helper import (
    load_certified_model,
    compute_cond_prob,
    compute_intervention,
    compute_coherence,
    compute_counterfactual_pns,
)

model = load_certified_model()
res = compute_cond_prob(model, "TargetVar", "TargetState", {"EvidenceVar": "EvidenceState"})
print(res["answer"])
\`\`\`

Rules:
- Use ONLY exact variable names and exact state names from the catalog above.
- Output ONLY valid Python code inside a single \`\`\`python ... \`\`\` block (no extra explanation).
- Allowed imports: \`mudilab_pgmpy_helper\`, \`pgmpy.readwrite\`, \`pgmpy.inference\`, \`math\`, \`json\`.

Query: ${query}`;
}

function buildBrowserTypedTools(): Array<Record<string, unknown>> {
  return [
    {
      type: 'function',
      function: {
        name: 'read_graph',
        description: 'Return the exact Bayesian Network variables, discrete states, and parent-child arcs.',
        parameters: { type: 'object', properties: {}, required: [] }
      }
    },
    {
      type: 'function',
      function: {
        name: 'cau_inference',
        description: 'Compute exact Bayesian Network causal inference (posterior, do-intervention, coherence, or Tian-Pearl counterfactual bounds).',
        parameters: {
          type: 'object',
          properties: {
            label: {
              type: 'string',
              enum: ['backward_reasoning', 'intervention', 'coherence', 'counterfactual']
            },
            input_vars: {
              type: 'object',
              description: 'Observed evidence or intervention variables mapped to exact state strings.'
            },
            output_var: { type: 'string', description: 'Exact target variable name.' },
            output_val: { type: 'string', description: 'Exact target state name.' }
          },
          required: ['label', 'input_vars', 'output_var', 'output_val']
        }
      }
    }
  ];
}

function stripThinkingBlocks(raw: string): string {
  const withoutClosed = String(raw || '').replace(/<think>[\s\S]*?<\/think>/gi, ' ');
  return withoutClosed.replace(/<think>[\s\S]*$/gi, ' ').trim();
}

function extractBrowserClassifierLabel(raw: string): string {
  const clean = stripThinkingBlocks(raw);
  if (clean.includes('{')) {
    const start = clean.indexOf('{');
    const end = clean.lastIndexOf('}');
    if (end > start) {
      try {
        const parsed = JSON.parse(clean.slice(start, end + 1)) as Record<string, unknown>;
        const args = parsed.arguments && typeof parsed.arguments === 'object' ? (parsed.arguments as Record<string, unknown>) : null;
        const candidate = String(args?.label ?? parsed.label ?? (parsed.tool !== 'cau_inference' ? parsed.tool || '' : '')).trim();
        if (candidate) {
          const hit = candidate
            .toLowerCase()
            .match(/\b(counterfactual|conterfactual|backward_reasoning|intervention|coherence|cond_prob|inter|influence)\b/);
          if (hit) return hit[1];
        }
      } catch {
        // fallback to token regex below
      }
    }
  }
  const tokenMatch = clean
    .toLowerCase()
    .match(/\b(counterfactual|conterfactual|backward_reasoning|intervention|coherence|cond_prob|inter|influence)\b/);
  if (tokenMatch) return tokenMatch[1];
  return clean.toLowerCase().replace(/[^a-z_]/g, '').slice(0, 40);
}

function parseBrowserToolEnvelope(rawText: string): Array<{ name: string; arguments: Record<string, unknown> }> {
  const clean = stripThinkingBlocks(rawText);
  const match = clean.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/i);
  const slice = match ? match[1] : clean.slice(clean.indexOf('{'), clean.lastIndexOf('}') + 1);
  if (!slice || !slice.startsWith('{')) return [];
  try {
    const parsed = JSON.parse(slice) as Record<string, unknown>;
    if (parsed.tool === 'cau_inference' || parsed.name === 'cau_inference') {
      const args = (parsed.arguments && typeof parsed.arguments === 'object' ? parsed.arguments : parsed) as Record<string, unknown>;
      return [{ name: 'cau_inference', arguments: args }];
    }
    if (parsed.tool === 'read_graph' || parsed.name === 'read_graph') {
      return [{ name: 'read_graph', arguments: {} }];
    }
  } catch {
    return [];
  }
  return [];
}

const ollamaThinkSupportCache = new Map<string, boolean>();

async function callBrowserOllamaChat(params: {
  host: string;
  model: string;
  messages: Array<Record<string, unknown>>;
  tools?: Array<Record<string, unknown>>;
  jsonMode?: boolean;
  jsonSchema?: Record<string, unknown>;
  noThink?: boolean;
  numPredict?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<{
  content: string;
  thinkingTruncatedNote?: string | null;
  toolCalls: Array<{
    name: string;
    arguments: Record<string, unknown>;
    invocationMode: MudilabToolInvocationMode;
    rawToolCall?: unknown;
  }>;
  rawToolCalls: unknown[];
  invocationMode: MudilabToolInvocationMode;
  usedToolsFallback: boolean;
  promptTokens: number;
  completionTokens: number;
  evalCount: number | null;
  doneReason: string | null;
  latencyMs: number;
  evalDurationS: number;
}> {
  const cleanHost = params.host.replace(/\/$/, '');
  const t0 = performance.now();
  const disableThink = params.noThink !== false;
  const cacheKey = `${cleanHost}::${params.model}`;
  const canSendThinkFalse = disableThink && ollamaThinkSupportCache.get(cacheKey) !== false;
  const baseTokens = params.numPredict ?? 512;
  // When thinking mode is active (noThink === false), allocate headroom so reasoning models
  // (e.g. Qwen3, DeepSeek-R1) finish <think> AND still have budget to emit the final answer/JSON.
  const maxTokens = disableThink
    ? baseTokens
    : baseTokens <= 128
      ? 1024
      : baseTokens <= 384
        ? 1536
        : Math.max(baseTokens, 2048);
  const stepTimeoutMs = params.timeoutMs ?? (disableThink ? 90000 : 150000);
  const hasToolsRequested = Boolean(params.tools && params.tools.length > 0);

  const buildPayload = (withTools: boolean, withNoThink: boolean, withSchema: boolean): Record<string, unknown> => {
    const p: Record<string, unknown> = {
      model: params.model,
      messages:
        !withTools && hasToolsRequested
          ? [
              ...params.messages,
              {
                role: 'system',
                content:
                  'To invoke a tool, reply ONLY with valid JSON: {"tool":"cau_inference","arguments":{"label":"backward_reasoning|intervention|coherence|counterfactual","input_vars":{"<VariableName>":"<StateName>"},"output_var":"<TargetVariableName>","output_val":"<TargetStateName>"}} or {"tool":"read_graph","arguments":{}}.'
              }
            ]
          : params.messages,
      stream: false,
      keep_alive: '10m',
      options: { temperature: 0, num_predict: maxTokens, num_ctx: 4096 }
    };
    if (withNoThink) p.think = false;
    if (withTools && params.tools && params.tools.length > 0) p.tools = params.tools;
    if (withSchema && params.jsonSchema) p.format = params.jsonSchema;
    else if (params.jsonMode || params.jsonSchema) p.format = 'json';
    return p;
  };

  // Combine user AbortSignal with a hard per-step timeout spanning BOTH fetch headers AND full response body read
  const stepController = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    stepController.abort();
  }, stepTimeoutMs);
  const onParentAbort = () => stepController.abort();
  if (params.signal) {
    if (params.signal.aborted) stepController.abort();
    else params.signal.addEventListener('abort', onParentAbort, { once: true });
  }

  let data: Record<string, unknown>;
  let usedToolsFallback = false;
  let tryTools = Boolean(params.tools && params.tools.length > 0);
  let tryNoThink = canSendThinkFalse;
  let trySchema = Boolean(params.jsonSchema);

  try {
    let resp = await fetch(`${cleanHost}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildPayload(tryTools, tryNoThink, trySchema)),
      signal: stepController.signal
    });

    // Retry gracefully if Ollama rejects `format` schema, `think`, or `tools` on this model/version (HTTP 400)
    for (let retry = 0; retry < 3 && resp.status === 400; retry++) {
      const errTxt = await resp.clone().text().catch(() => '');
      let changed = false;
      if (trySchema && /format|schema|grammar|invalid/i.test(errTxt)) {
        trySchema = false;
        changed = true;
      } else if (tryNoThink && /think|unknown field|invalid option/i.test(errTxt)) {
        ollamaThinkSupportCache.set(cacheKey, false);
        tryNoThink = false;
        changed = true;
      } else if (tryTools && /does not support tools|tool/i.test(errTxt)) {
        usedToolsFallback = true;
        tryTools = false;
        changed = true;
      }
      if (!changed) break;
      resp = await fetch(`${cleanHost}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildPayload(tryTools, tryNoThink, trySchema)),
        signal: stepController.signal
      });
    }

    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      throw new Error(`Ollama /api/chat (${params.model}) HTTP ${resp.status}: ${txt.slice(0, 220)}`);
    }

    // Body read stays INSIDE the try block so stepTimeoutMs enforces a real deadline on slow/stalled responses
    data = (await resp.json()) as Record<string, unknown>;
  } catch (err) {
    if (timedOut) {
      throw new Error(`Timeout Ollama (${Math.round(stepTimeoutMs / 1000)}s) su ${params.model}.`);
    }
    if ((err as Error).name === 'AbortError') throw err;
    if (err instanceof Error && err.message.startsWith('Ollama /api/chat')) throw err;
    throw new Error(
      `Ollama locale non raggiungibile su ${cleanHost}. Avvia Ollama con OLLAMA_ORIGINS="*" (es. OLLAMA_ORIGINS="*" ollama serve) oppure seleziona un modello Cloud o Dry-Run.`
    );
  } finally {
    clearTimeout(timer);
    if (params.signal) params.signal.removeEventListener('abort', onParentAbort);
  }

  const msg = (data.message || {}) as Record<string, unknown>;
  const rawTools = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
  let toolCalls: Array<{
    name: string;
    arguments: Record<string, unknown>;
    invocationMode: MudilabToolInvocationMode;
    rawToolCall?: unknown;
  }> = [];
  for (const tc of rawTools) {
    if (!tc || typeof tc !== 'object') continue;
    const fn = ((tc as Record<string, unknown>).function || tc) as Record<string, unknown>;
    const name = String(fn.name || '');
    let args: Record<string, unknown> = {};
    if (typeof fn.arguments === 'string') {
      try {
        args = JSON.parse(fn.arguments) as Record<string, unknown>;
      } catch {
        args = {};
      }
    } else if (fn.arguments && typeof fn.arguments === 'object') {
      args = fn.arguments as Record<string, unknown>;
    }
    if (name) {
      toolCalls.push({
        name,
        arguments: args,
        invocationMode: 'native_tool_call',
        rawToolCall: tc
      });
    }
  }

  const rawContent = String(msg.content || '');
  const rawThinking = typeof msg.thinking === 'string' ? msg.thinking : '';
  let invocationMode: MudilabToolInvocationMode = toolCalls.length > 0 ? 'native_tool_call' : 'none';
  if (toolCalls.length === 0 && (params.tools?.length || usedToolsFallback)) {
    const emulated = parseBrowserToolEnvelope(rawContent);
    if (emulated.length > 0) {
      toolCalls = emulated.map((e) => ({
        ...e,
        invocationMode: 'json_emulated_tool_call' as const
      }));
      invocationMode = 'json_emulated_tool_call';
    }
  }

  const totalNs = Number(data.total_duration || 0);
  const evalNs = Number(data.eval_duration || 0) + Number(data.prompt_eval_duration || 0);
  const latencyMs = Math.round((performance.now() - t0) * 100) / 100;
  const evalDurationS = evalNs > 0 ? evalNs / 1e9 : totalNs > 0 ? totalNs / 1e9 : latencyMs / 1000;
  const doneReason = typeof data.done_reason === 'string' ? data.done_reason : null;
  const thinkingTruncatedNote =
    !rawContent.trim() && toolCalls.length === 0 && doneReason === 'length' && rawThinking.trim().length > 0
      ? `[thinking truncated at num_predict=${maxTokens} before emitting final output]`
      : null;

  return {
    content: rawContent,
    thinkingTruncatedNote,
    toolCalls,
    rawToolCalls: rawTools,
    invocationMode,
    usedToolsFallback,
    promptTokens: Number(data.prompt_eval_count || 0),
    completionTokens: Number(data.eval_count || 0),
    evalCount: typeof data.eval_count === 'number' ? data.eval_count : null,
    doneReason,
    latencyMs,
    evalDurationS
  };
}

async function normalizeAndInferViaServer(params: {
  suiteId: string;
  networkVariant: 'base' | 'perturbed';
  rawLabel?: string | null;
  rawPayload: unknown;
  query?: string;
  runSemanticVerify?: boolean;
}): Promise<Record<string, unknown>> {
  const resp = await fetch('/api/mudilab/normalize-infer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params)
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(String((err as Record<string, unknown>).error || `HTTP ${resp.status}`));
  }
  return (await resp.json()) as Record<string, unknown>;
}

async function prepareB5ContextViaServer(params: {
  suiteId: string;
  networkVariant: 'base' | 'perturbed';
  query: string;
}): Promise<Record<string, unknown>> {
  const resp = await fetch('/api/mudilab/prepare-b5', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params)
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(String((err as Record<string, unknown>).error || `HTTP ${resp.status}`));
  }
  return (await resp.json()) as Record<string, unknown>;
}

async function executePgmpyCodeViaServer(params: {
  suiteId: string;
  networkVariant: 'base' | 'perturbed';
  code: string;
  timeoutSec?: number;
}): Promise<Record<string, unknown>> {
  const resp = await fetch('/api/mudilab/execute-pgmpy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params)
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(String((err as Record<string, unknown>).error || `HTTP ${resp.status}`));
  }
  return (await resp.json()) as Record<string, unknown>;
}

async function evaluateViaServer(payload: Record<string, unknown>): Promise<MudilabVerdict> {
  const resp = await fetch('/api/mudilab/evaluate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(String((err as Record<string, unknown>).error || `HTTP ${resp.status}`));
  }
  return (await resp.json()) as MudilabVerdict;
}

const NON_MEASURED_ENERGY_DOMAIN_RE = /simulated|physics|estimated|cloud|unavailable|modelled|heuristic/i;

const NON_MEASURED_METHOD_RE =
  /simulated|physics|estimated|cloud|unavailable|modelled|heuristic|fallback|mock|unknown|none/i;

function hasVerifiableHardwareProvenance(fData: Record<string, unknown>): boolean {
  const containers: Record<string, unknown>[] = [fData];
  if (fData.provenance && typeof fData.provenance === 'object' && !Array.isArray(fData.provenance)) {
    containers.push(fData.provenance as Record<string, unknown>);
  }
  if (fData.measurement && typeof fData.measurement === 'object' && !Array.isArray(fData.measurement)) {
    containers.push(fData.measurement as Record<string, unknown>);
  }

  const nonEmptyString = (v: unknown): string | null => {
    if (typeof v !== 'string') return null;
    const trimmed = v.trim();
    return trimmed.length > 0 ? trimmed : null;
  };

  let hasMeasuredMethod = false;
  let hasSensorId = false;

  for (const obj of containers) {
    for (const key of ['method', 'energy_calculation_method', 'energy_method', 'measurement_method', 'sensor_method']) {
      const mVal = nonEmptyString(obj[key]);
      if (mVal) {
        if (NON_MEASURED_METHOD_RE.test(mVal)) {
          return false;
        }
        hasMeasuredMethod = true;
      }
    }
    for (const key of ['counter_id', 'sensor_id', 'hardware_source', 'device_id']) {
      const idVal = nonEmptyString(obj[key]);
      if (idVal && !NON_MEASURED_METHOD_RE.test(idVal)) {
        hasSensorId = true;
      }
    }
  }

  // Empty objects like provenance: {} or measurement: {} are NEVER accepted as verifiable hardware provenance.
  return hasMeasuredMethod || hasSensorId;
}

export function resolveFailClosedQualityBadge(
  fData: Record<string, unknown> | null | undefined,
  domain: string
): 'VALID' | 'UNCERTAIN' | 'UNAVAILABLE' {
  const cleanDomain = String(domain || '').trim().toLowerCase();
  if (!cleanDomain || cleanDomain === 'unavailable') return 'UNAVAILABLE';
  // Fail-closed: simulated, physics-fallback, estimated, or cloud domains can NEVER be VALID
  if (NON_MEASURED_ENERGY_DOMAIN_RE.test(cleanDomain)) {
    return 'UNCERTAIN';
  }
  if (!fData || typeof fData !== 'object') return 'UNCERTAIN';

  const raw = String(fData.raw_status ?? fData.quality_badge ?? '').trim().toUpperCase();
  const verdict = String(fData.quality_verdict ?? '').trim().toLowerCase();

  if (raw === 'UNAVAILABLE' || raw === 'INVALID' || verdict === 'unavailable' || verdict === 'invalid') {
    return 'UNAVAILABLE';
  }
  if (raw === 'INCONCLUSIVE' || raw === 'QUALIFIED' || verdict === 'uncertain' || verdict === 'inconclusive') {
    return 'UNCERTAIN';
  }

  // Require concrete, verifiable hardware method or counter/sensor ID before promoting to VALID
  if ((verdict === 'valid' || raw === 'VALID') && hasVerifiableHardwareProvenance(fData)) {
    return 'VALID';
  }
  return 'UNCERTAIN';
}

function asFiniteNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function extractBridgeEnergyTelemetry(
  fData: Record<string, unknown>,
  sessionId: string | null,
  grossJ: number,
  incrementalJ: number | null,
  domain: string
): MudilabEnergyTelemetry {
  const baseline = (fData.baseline && typeof fData.baseline === 'object' ? fData.baseline : null) as Record<string, unknown> | null;
  const prov = (fData.provenance && typeof fData.provenance === 'object' ? fData.provenance : null) as Record<string, unknown> | null;
  const uBudget = (fData.uncertainty_budget && typeof fData.uncertainty_budget === 'object' ? fData.uncertainty_budget : null) as Record<string, unknown> | null;
  const reasons = Array.isArray(fData.reasons)
    ? fData.reasons.map(String)
    : Array.isArray(fData.quality_reasons)
      ? fData.quality_reasons.map(String)
      : undefined;

  return {
    grossJ,
    incrementalJ,
    domain,
    qualityBadge: resolveFailClosedQualityBadge(fData, domain),
    sessionId,
    method: typeof fData.method === 'string'
      ? fData.method
      : typeof fData.energy_calculation_method === 'string'
        ? fData.energy_calculation_method
        : typeof prov?.method === 'string'
          ? prov.method
          : null,
    counterId: typeof fData.counter_id === 'string'
      ? fData.counter_id
      : typeof fData.sensor_id === 'string'
        ? fData.sensor_id
        : typeof prov?.counter_id === 'string'
          ? prov.counter_id
          : null,
    rawStatus: typeof fData.raw_status === 'string' ? fData.raw_status : null,
    qualityVerdict: typeof fData.quality_verdict === 'string' ? fData.quality_verdict : null,
    reasons,
    baselinePowerW: asFiniteNum(fData.baseline_power_w ?? baseline?.power_w),
    baselineUncertaintyW: asFiniteNum(fData.baseline_uncertainty_w ?? baseline?.uncertainty_w),
    preMedianW: asFiniteNum(fData.pre_median_w ?? baseline?.pre_median_w),
    postMedianW: asFiniteNum(fData.post_median_w ?? baseline?.post_median_w),
    preCvPercent: asFiniteNum(fData.pre_cv_percent ?? baseline?.pre_cv_percent),
    postCvPercent: asFiniteNum(fData.post_cv_percent ?? baseline?.post_cv_percent),
    driftPercent: asFiniteNum(fData.drift_percent ?? baseline?.drift_percent),
    snr: asFiniteNum(fData.snr),
    uncertaintyBudget: uBudget,
    provenance: prov
  };
}

const MUDILAB_BRIDGE_BEGIN_OPTS = {
  baseline_protocol: 'baseline_v2',
  environment_mode: 'real_world',
  execution_mode: 'live_interactive',
  ui_active: true,
  web_server_active: true,
  capture_post: false,
  baseline_blocks: 1,
  baseline_max_blocks: 2,
  min_samples: 3,
  sample_interval_s: 0.15,
  min_duration_s: 0.45,
  max_duration_s: 1.2,
  record_curve: false
} as const;

async function runLocalOllamaMudilabStrategy(
  params: {
    strategyId: MudilabStrategyId;
    suiteId: string;
    networkVariant: 'base' | 'perturbed';
    query: string;
    model: string;
    ollamaHost: string;
    noThink?: boolean;
    sensorBridgeHost?: string | null;
    sensorBridgeConnected?: boolean;
    taskMeta?: MudilabBenchmarkTask | null;
  },
  signal?: AbortSignal
): Promise<MudilabRunTrace> {
  const { strategyId, suiteId, networkVariant, query, model, ollamaHost, noThink = true, taskMeta } = params;
  const track: 'C0' | 'A' | 'B' =
    strategyId === 'C0_direct_llm' ? 'C0' : strategyId.startsWith('A') ? 'A' : 'B';
  const toolCaller: 'none' | 'llm' | 'python' =
    track === 'C0' ? 'none' : track === 'A' ? 'llm' : 'python';

  const suite = await fetchMudilabSuite(suiteId);
  const net = networkVariant === 'perturbed' ? suite.perturbedNetwork : suite.baseNetwork;
  const compactDesc = net.compactDescription;

  let bridgeSessionId: string | null = null;
  const bridgeUrl = params.sensorBridgeConnected && params.sensorBridgeHost ? params.sensorBridgeHost.replace(/\/$/, '') : null;
  if (bridgeUrl) {
    try {
      const bResp = await fetch(`${bridgeUrl}/session/begin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...MUDILAB_BRIDGE_BEGIN_OPTS,
          profile_id: `mudilab:${strategyId}:${taskMeta?.taskId || 'custom'}`
        }),
        signal: AbortSignal.timeout(10000)
      });
      if (bResp.ok) {
        const bData = (await bResp.json()) as Record<string, unknown>;
        if (typeof bData.session_id === 'string') bridgeSessionId = bData.session_id;
      }
    } catch {
      bridgeSessionId = null;
    }
  }

  const tStart = performance.now();
  const steps: MudilabRunTrace['steps'] = [];
  const toolCalls: MudilabRunTrace['toolCalls'] = [];
  const rawToolCallsAll: unknown[] = [];
  const adjustments: string[] = [];

  let predictedLabel = '';
  let predictedInput: Record<string, string> = {};
  let predictedTargetVar = '';
  let predictedTargetState = '';
  let toolResult: Record<string, unknown> | null = null;
  let finalAnswer = '';
  let preToolFailure = '';
  let generatedCode: string | undefined;
  let codegenEngine: string | undefined;
  let reasoningSummary: string | undefined;
  let semanticWarnings: string[] | undefined;
  let cascadeEscalated: boolean | undefined;
  let cascadeEscalationModel: string | undefined;
  let totalPromptTokens = 0;
  let totalCompletionTokens = 0;
  let totalEvalS = 0;
  let bridgeClosed = false;

  try {

  if (track === 'C0') {
    const directSystem = `You are a causal reasoning assistant answering WITHOUT any external computational tools.\nGiven the Bayesian Network structure below, answer directly in at most 3 short sentences:\n- For conditional probability or intervention queries, state the final decimal probability in [0, 1] (e.g., 0.2117).\n- For coherence queries, explicitly state whether the evidences are "strongly compatible" or "NOT strongly compatible" AND give the decimal probability.\n- For counterfactual queries, provide the exact probability interval [lower, upper] in [0, 1].\n\n${compactDesc}`;
    const sDirect = await callBrowserOllamaChat({
      host: ollamaHost,
      model,
      messages: [
        { role: 'system', content: directSystem },
        { role: 'user', content: query }
      ],
      noThink,
      numPredict: 512,
      signal
    });
    totalPromptTokens += sDirect.promptTokens;
    totalCompletionTokens += sDirect.completionTokens;
    totalEvalS += sDirect.evalDurationS;
    finalAnswer = sDirect.content;
    steps.push({
      name: 'direct_zero_tool_llm',
      latencyMs: sDirect.latencyMs,
      promptTokens: sDirect.promptTokens,
      completionTokens: sDirect.completionTokens,
      evalCount: sDirect.evalCount,
      doneReason: sDirect.doneReason,
      toolInvocationMode: 'none',
      outputPreview: (sDirect.content || sDirect.thinkingTruncatedNote || '').slice(0, 260)
    });
  } else if (track === 'A') {
    const tools = buildBrowserTypedTools();
    const sys =
      strategyId === 'A2_llm_tools_typed'
        ? `You are an expert in causal inference.\nYou MUST invoke \`cau_inference\` with ALL 4 required arguments: label ("backward_reasoning" | "intervention" | "coherence" | "counterfactual"), input_vars (exact {Var: State} object), output_var (exact variable), output_val (exact state).\n${compactDesc}\n${BROWSER_DISAMBIGUATION_RULES}`
        : `You are an expert in causal inference.\nUse \`read_graph\` to inspect the network and \`cau_inference\` to compute the exact causal result. You MUST invoke \`cau_inference\` with ALL 4 required arguments: label, input_vars, output_var, output_val.`;
    const messages: Array<Record<string, unknown>> = [
      { role: 'system', content: sys },
      { role: 'user', content: query }
    ];

    for (let turn = 0; turn < 3; turn++) {
      const stepRes = await callBrowserOllamaChat({
        host: ollamaHost,
        model,
        messages,
        tools,
        noThink,
        numPredict: 512,
        signal
      });
      totalPromptTokens += stepRes.promptTokens;
      totalCompletionTokens += stepRes.completionTokens;
      totalEvalS += stepRes.evalDurationS;
      if (stepRes.rawToolCalls.length > 0) {
        rawToolCallsAll.push(...stepRes.rawToolCalls);
      }
      steps.push({
        name: `llm_tool_turn_${turn + 1}`,
        latencyMs: stepRes.latencyMs,
        promptTokens: stepRes.promptTokens,
        completionTokens: stepRes.completionTokens,
        evalCount: stepRes.evalCount,
        doneReason: stepRes.doneReason,
        toolInvocationMode: stepRes.invocationMode,
        outputPreview:
          stepRes.toolCalls.length > 0
            ? stepRes.toolCalls.map((t) => `${t.name}(${JSON.stringify(t.arguments)})`).join('; ').slice(0, 260)
            : stepRes.content.slice(0, 260)
      });

      if (stepRes.toolCalls.length === 0) {
        finalAnswer = stepRes.content;
        break;
      }

      const assistantMsg: Record<string, unknown> = {
        role: 'assistant',
        content: stepRes.content || ''
      };
      if (stepRes.rawToolCalls.length > 0) {
        assistantMsg.tool_calls = stepRes.rawToolCalls;
      }
      messages.push(assistantMsg);

      for (const tc of stepRes.toolCalls) {
        if (tc.name === 'read_graph') {
          toolCalls.push({
            caller: 'llm',
            invocationMode: tc.invocationMode,
            rawToolCall: tc.rawToolCall,
            name: 'read_graph',
            args: {},
            ok: true
          });
          messages.push({ role: 'tool', content: compactDesc });
        } else if (tc.name === 'cau_inference') {
          const rawLbl = String(tc.arguments.label || '');
          const rawInput = (tc.arguments.input_vars || tc.arguments.input || {}) as Record<string, unknown>;
          const outObj =
            tc.arguments.output && typeof tc.arguments.output === 'object'
              ? (tc.arguments.output as Record<string, unknown>)
              : null;
          const [outObjK, outObjV] = outObj ? Object.entries(outObj)[0] || ['', ''] : ['', ''];
          const rawOutVar = String(tc.arguments.output_var || outObjK || '');
          const rawOutVal = String(tc.arguments.output_val ?? outObjV ?? '');
          const inf = await normalizeAndInferViaServer({
            suiteId,
            networkVariant,
            rawLabel: rawLbl,
            rawPayload: {
              input: rawInput,
              output: rawOutVar ? { [rawOutVar]: rawOutVal } : tc.arguments.output || {}
            }
          });
          toolResult = inf;
          predictedLabel = String(inf.canonicalLabel || rawLbl);
          predictedInput = (inf.normalized_input || rawInput) as Record<string, string>;
          if (inf.normalized_output && typeof inf.normalized_output === 'object') {
            const [k, v] = Object.entries(inf.normalized_output as Record<string, string>)[0] || ['', ''];
            predictedTargetVar = k;
            predictedTargetState = v;
          } else {
            predictedTargetVar = rawOutVar;
            predictedTargetState = rawOutVal;
          }
          if (Array.isArray(inf.adjustments)) adjustments.push(...inf.adjustments.map(String));
          toolCalls.push({
            caller: 'llm',
            invocationMode: tc.invocationMode,
            rawToolCall: tc.rawToolCall,
            name: 'cau_inference',
            args: tc.arguments,
            ok: Boolean(inf.ok),
            error: inf.ok
              ? undefined
              : String(inf.error || (Array.isArray(inf.errors) ? inf.errors.join('; ') : 'Tool error'))
          });
          messages.push({ role: 'tool', content: JSON.stringify(inf) });
          if (inf.ok) {
            preToolFailure = '';
            finalAnswer = String(inf.answer || '');
          } else {
            preToolFailure = String(inf.failureCategory || '');
          }
        } else {
          toolCalls.push({
            caller: 'llm',
            invocationMode: tc.invocationMode,
            rawToolCall: tc.rawToolCall,
            name: tc.name,
            args: tc.arguments,
            ok: false,
            error: 'Unknown tool'
          });
          messages.push({ role: 'tool', content: `Error: unknown tool ${tc.name}` });
        }
      }
      if (toolResult && toolResult.ok) break;
    }
  } else if (strategyId === 'B4_py_pgmpy_codegen') {
    const b4Prompt = buildBrowserB4CodegenPrompt(compactDesc, query);
    const sCode = await callBrowserOllamaChat({
      host: ollamaHost,
      model,
      messages: [{ role: 'user', content: b4Prompt }],
      jsonMode: false,
      noThink,
      numPredict: 768,
      signal
    });
    totalPromptTokens += sCode.promptTokens;
    totalCompletionTokens += sCode.completionTokens;
    totalEvalS += sCode.evalDurationS;
    steps.push({
      name: 'pgmpy_python_codegen',
      latencyMs: sCode.latencyMs,
      promptTokens: sCode.promptTokens,
      completionTokens: sCode.completionTokens,
      evalCount: sCode.evalCount,
      doneReason: sCode.doneReason,
      toolInvocationMode: 'python_codegen_sandbox',
      outputPreview: (sCode.content || sCode.thinkingTruncatedNote || '').slice(0, 260)
    });

    const tExec0 = performance.now();
    const execOut = await executePgmpyCodeViaServer({
      suiteId,
      networkVariant,
      code: sCode.content,
      timeoutSec: 12
    });
    const execLatMs = Math.round((performance.now() - tExec0) * 100) / 100;
    generatedCode = String(execOut.codeExtracted || sCode.content);
    codegenEngine = String(execOut.engineBackend || '');
    toolResult = execOut;
    predictedLabel = String(execOut.predictedLabel || '');
    predictedInput = (execOut.predictedInput || {}) as Record<string, string>;
    predictedTargetVar = String(execOut.predictedTargetVar || '');
    predictedTargetState = String(execOut.predictedTargetState || '');
    const isAstBlocked =
      execOut.failureCategory === 'codegen_syntax_error' ||
      execOut.failureCategory === 'codegen_security_rejected';

    if (!isAstBlocked) {
      toolCalls.push({
        caller: 'python',
        invocationMode: 'python_codegen_sandbox',
        name: 'pgmpy_sandbox',
        args: {
          label: predictedLabel,
          input_vars: predictedInput,
          output_var: predictedTargetVar,
          output_val: predictedTargetState,
          codegenEngine
        },
        ok: Boolean(execOut.ok),
        error: execOut.ok ? undefined : String(execOut.error || 'sandbox error')
      });
    }
    steps.push({
      name: 'pgmpy_sandbox_exec',
      latencyMs: execLatMs,
      promptTokens: 0,
      completionTokens: 0,
      toolInvocationMode: 'python_codegen_sandbox',
      outputPreview: String(execOut.answer || execOut.error || '').slice(0, 260)
    });

    if (execOut.ok) {
      finalAnswer = String(execOut.answer || '');
      preToolFailure = '';
    } else {
      preToolFailure = String(execOut.failureCategory || 'codegen_runtime_error');
      finalAnswer = `Pre-tool validation failed: ${String(execOut.error || 'pgmpy codegen execution failed')}`;
    }
  } else {
    // Track B: Python-orchestrated tool calling via Ollama JSON extraction (B1 / B2 / B3 / B5 / B6)
    const isB5OrB6 = strategyId === 'B5_py_constrained_verified' || strategyId === 'B6_py_energy_cascade';
    if (isB5OrB6) {
      const b5Ctx = await prepareB5ContextViaServer({ suiteId, networkVariant, query });
      const b5Schema = (b5Ctx.jsonSchema && typeof b5Ctx.jsonSchema === 'object'
        ? b5Ctx.jsonSchema
        : undefined) as Record<string, unknown> | undefined;
      const linkingBlock = String(b5Ctx.linkingBlock || '');
      const b5Prompt = buildBrowserB5ConstrainedPrompt(compactDesc, linkingBlock, query);

      const executeBrowserB5Pass = async (
        stepPrefix: string,
        activeModel: string
      ): Promise<{ inf: Record<string, unknown>; lastDoneReason: string | null }> => {
        const s1 = await callBrowserOllamaChat({
          host: ollamaHost,
          model: activeModel,
          messages: [{ role: 'user', content: b5Prompt }],
          jsonMode: true,
          jsonSchema: b5Schema,
          noThink,
          numPredict: 512,
          signal
        });
        totalPromptTokens += s1.promptTokens;
        totalCompletionTokens += s1.completionTokens;
        totalEvalS += s1.evalDurationS;
        steps.push({
          name: `${stepPrefix}_extract`,
          latencyMs: s1.latencyMs,
          promptTokens: s1.promptTokens,
          completionTokens: s1.completionTokens,
          evalCount: s1.evalCount,
          doneReason: s1.doneReason,
          toolInvocationMode: 'python_constrained_verified',
          outputPreview: (s1.content || s1.thinkingTruncatedNote || '').slice(0, 260)
        });

        let inf = await normalizeAndInferViaServer({
          suiteId,
          networkVariant,
          rawPayload: s1.content,
          query,
          runSemanticVerify: true
        });
        const semCheck1 = (inf.semanticCheck && typeof inf.semanticCheck === 'object'
          ? inf.semanticCheck
          : null) as { warnings?: string[]; repairHints?: string[]; needsRepair?: boolean } | null;

        let lastDoneReason = s1.doneReason;
        if (!inf.ok || Boolean(semCheck1?.needsRepair)) {
          const issues: string[] = [];
          if (Array.isArray(inf.errors)) issues.push(...inf.errors.map(String));
          else if (!inf.ok && inf.error) issues.push(String(inf.error));
          if (Array.isArray(semCheck1?.warnings)) issues.push(...semCheck1.warnings.map(String));
          const hints = Array.isArray(semCheck1?.repairHints) ? semCheck1.repairHints.map(String) : [];

          const repPrompt = `Your previous structured extraction triggered deterministic verification diagnostics:
DIAGNOSTICS:
- ${issues.join('\n- ')}
${hints.length > 0 ? `\nCORRECTION RULES:\n- ${hints.join('\n- ')}\n` : ''}
CANDIDATE NODES:
${linkingBlock}

FULL NETWORK CATALOG:
${compactDesc}

Query: ${query}
Return ONLY corrected JSON with "reasoning" FIRST:
{"reasoning": "<brief fix explanation>", "label": "<backward_reasoning|intervention|coherence|counterfactual>", "input_pairs": [{"var": "<ExactNodeName>", "state": "<ExactStateName>"}], "target_var": "<ExactTargetNodeName>", "target_state": "<ExactTargetStateName>"}`;

          const sRep = await callBrowserOllamaChat({
            host: ollamaHost,
            model: activeModel,
            messages: [{ role: 'user', content: repPrompt }],
            jsonMode: true,
            jsonSchema: b5Schema,
            noThink,
            numPredict: 512,
            signal
          });
          totalPromptTokens += sRep.promptTokens;
          totalCompletionTokens += sRep.completionTokens;
          totalEvalS += sRep.evalDurationS;
          lastDoneReason = sRep.doneReason;
          steps.push({
            name: `${stepPrefix}_semantic_repair`,
            latencyMs: sRep.latencyMs,
            promptTokens: sRep.promptTokens,
            completionTokens: sRep.completionTokens,
            evalCount: sRep.evalCount,
            doneReason: sRep.doneReason,
            toolInvocationMode: 'python_constrained_verified',
            outputPreview: (sRep.content || sRep.thinkingTruncatedNote || '').slice(0, 260)
          });
          const infRep = await normalizeAndInferViaServer({
            suiteId,
            networkVariant,
            rawPayload: sRep.content,
            query,
            runSemanticVerify: true
          });
          if (infRep.ok || !inf.ok) {
            inf = infRep;
          }
        }
        return { inf, lastDoneReason };
      };

      const primaryOut = await executeBrowserB5Pass('b5_constrained', model);
      let finalInf = primaryOut.inf;

      if (strategyId === 'B6_py_energy_cascade') {
        const semAfter = (finalInf.semanticCheck && typeof finalInf.semanticCheck === 'object'
          ? finalInf.semanticCheck
          : null) as { needsCascade?: boolean } | null;
        const targetEscModel = 'qwen3:14b';
        const shouldEscalate =
          targetEscModel !== model &&
          (!finalInf.ok || Boolean(semAfter?.needsCascade) || primaryOut.lastDoneReason === 'length');
        if (shouldEscalate) {
          try {
            const escOut = await executeBrowserB5Pass('b6_cascade', targetEscModel);
            cascadeEscalated = true;
            cascadeEscalationModel = targetEscModel;
            if (escOut.inf.ok || !finalInf.ok) {
              finalInf = escOut.inf;
            }
          } catch {
            cascadeEscalated = false;
          }
        } else {
          cascadeEscalated = false;
        }
      }

      toolResult = finalInf;
      predictedLabel = String(finalInf.canonicalLabel || '');
      if (typeof finalInf.reasoningSummary === 'string' && finalInf.reasoningSummary) {
        reasoningSummary = finalInf.reasoningSummary;
      }
      const finalSem = (finalInf.semanticCheck && typeof finalInf.semanticCheck === 'object'
        ? finalInf.semanticCheck
        : null) as { warnings?: string[] } | null;
      if (Array.isArray(finalSem?.warnings) && finalSem.warnings.length > 0) {
        semanticWarnings = finalSem.warnings.map(String);
      }
    } else if (strategyId === 'B3_py_single_pass') {
      const p1 = `${BROWSER_CLASSIFIER_SYSTEM}\n\n${compactDesc}\n${BROWSER_DISAMBIGUATION_RULES}\n\nIMPORTANT: In "input" and "output", use the ACTUAL network variable names as JSON keys and their exact state names as values (NEVER write literal keys like "Var", "State", "TargetVar", or "TargetState").\n"label" MUST be exactly one of: "backward_reasoning", "intervention", "coherence", "counterfactual".\nReturn ONLY valid JSON: {"label": "<one_of_4_labels>", "input": {"<VariableName>": "<StateName>"}, "output": {"<TargetVariableName>": "<TargetStateName>"}}\nQuery: ${query}`;
      const s1 = await callBrowserOllamaChat({
        host: ollamaHost,
        model,
        messages: [{ role: 'user', content: p1 }],
        jsonMode: true,
        noThink,
        numPredict: 384,
        signal
      });
      totalPromptTokens += s1.promptTokens;
      totalCompletionTokens += s1.completionTokens;
      totalEvalS += s1.evalDurationS;
      steps.push({
        name: 'single_pass_extract',
        latencyMs: s1.latencyMs,
        promptTokens: s1.promptTokens,
        completionTokens: s1.completionTokens,
        evalCount: s1.evalCount,
        doneReason: s1.doneReason,
        toolInvocationMode: 'python_orchestrated_call',
        outputPreview: (s1.content || s1.thinkingTruncatedNote || '').slice(0, 260)
      });

      let inf = await normalizeAndInferViaServer({ suiteId, networkVariant, rawPayload: s1.content });
      if (!inf.ok) {
        const repPrompt = `Your JSON failed validation: ${Array.isArray(inf.errors) ? inf.errors.join('; ') : String(inf.error || '')}.\n"label" MUST be exactly one of: "backward_reasoning", "intervention", "coherence", "counterfactual".\nUse ONLY exact variable names as JSON keys and exact state names as JSON values from:\n${compactDesc}\nQuery: ${query}\nReturn ONLY corrected JSON {"label": "<one_of_4_labels>", "input": {"<VariableName>": "<StateName>"}, "output": {"<TargetVariableName>": "<TargetStateName>"}}.`;
        const sRep = await callBrowserOllamaChat({
          host: ollamaHost,
          model,
          messages: [{ role: 'user', content: repPrompt }],
          jsonMode: true,
          noThink,
          numPredict: 384,
          signal
        });
        totalPromptTokens += sRep.promptTokens;
        totalCompletionTokens += sRep.completionTokens;
        totalEvalS += sRep.evalDurationS;
        steps.push({
          name: 'schema_auto_repair',
          latencyMs: sRep.latencyMs,
          promptTokens: sRep.promptTokens,
          completionTokens: sRep.completionTokens,
          evalCount: sRep.evalCount,
          doneReason: sRep.doneReason,
          toolInvocationMode: 'python_orchestrated_call',
          outputPreview: (sRep.content || sRep.thinkingTruncatedNote || '').slice(0, 260)
        });
        inf = await normalizeAndInferViaServer({ suiteId, networkVariant, rawPayload: sRep.content });
      }
      toolResult = inf;
      predictedLabel = String(inf.canonicalLabel || '');
    } else {
      const sCls = await callBrowserOllamaChat({
        host: ollamaHost,
        model,
        messages: [
          { role: 'system', content: BROWSER_CLASSIFIER_SYSTEM },
          { role: 'user', content: query }
        ],
        noThink,
        numPredict: 96,
        signal
      });
      totalPromptTokens += sCls.promptTokens;
      totalCompletionTokens += sCls.completionTokens;
      totalEvalS += sCls.evalDurationS;
      predictedLabel = extractBrowserClassifierLabel(sCls.content);
      steps.push({
        name: 'classificator',
        latencyMs: sCls.latencyMs,
        promptTokens: sCls.promptTokens,
        completionTokens: sCls.completionTokens,
        evalCount: sCls.evalCount,
        doneReason: sCls.doneReason,
        toolInvocationMode: 'python_orchestrated_call',
        outputPreview: (predictedLabel || sCls.thinkingTruncatedNote || '').slice(0, 260)
      });

      const extPrompt = `Extract the query variables using ONLY this Bayesian Network vocabulary:\n${compactDesc}\n${BROWSER_DISAMBIGUATION_RULES}\nIMPORTANT: Use the ACTUAL network variable names as JSON keys and their exact state names as values (NEVER write literal keys like "Var", "State", "TargetVar", or "TargetState").\nReturn ONLY valid JSON: {"input": {"<VariableName>": "<StateName>"}, "output": {"<TargetVariableName>": "<TargetStateName>"}}\nLabel: ${predictedLabel}\nQuery: ${query}`;
      const sExt = await callBrowserOllamaChat({
        host: ollamaHost,
        model,
        messages: [{ role: 'user', content: extPrompt }],
        jsonMode: true,
        noThink,
        numPredict: 384,
        signal
      });
      totalPromptTokens += sExt.promptTokens;
      totalCompletionTokens += sExt.completionTokens;
      totalEvalS += sExt.evalDurationS;
      steps.push({
        name: 'translator',
        latencyMs: sExt.latencyMs,
        promptTokens: sExt.promptTokens,
        completionTokens: sExt.completionTokens,
        evalCount: sExt.evalCount,
        doneReason: sExt.doneReason,
        toolInvocationMode: 'python_orchestrated_call',
        outputPreview: (sExt.content || sExt.thinkingTruncatedNote || '').slice(0, 260)
      });

      toolResult = await normalizeAndInferViaServer({
        suiteId,
        networkVariant,
        rawLabel: predictedLabel,
        rawPayload: sExt.content
      });
      predictedLabel = String(toolResult.canonicalLabel || predictedLabel);
    }

    if (toolResult && Array.isArray(toolResult.adjustments)) {
      adjustments.push(...toolResult.adjustments.map(String));
    }
    if (toolResult && toolResult.ok) {
      predictedInput = (toolResult.normalized_input || {}) as Record<string, string>;
      const [ov, os] = Object.entries((toolResult.normalized_output || {}) as Record<string, string>)[0] || ['', ''];
      predictedTargetVar = ov;
      predictedTargetState = os;
      toolCalls.push({
        caller: 'python',
        invocationMode: isB5OrB6 ? 'python_constrained_verified' : 'python_orchestrated_call',
        name: 'cau_inference',
        args: { label: predictedLabel, input_vars: predictedInput, output_var: ov, output_val: os },
        ok: true
      });
      finalAnswer = String(toolResult.answer || '');

      if (strategyId === 'B2_py_explained') {
        const sExp = await callBrowserOllamaChat({
          host: ollamaHost,
          model,
          messages: [
            {
              role: 'user',
              content: `Question: ${query}\nExact causal engine output: ${finalAnswer}\nWrite a concise 2-sentence causal explanation preserving the exact computed number.`
            }
          ],
          noThink,
          numPredict: 384,
          signal
        });
        totalPromptTokens += sExp.promptTokens;
        totalCompletionTokens += sExp.completionTokens;
        totalEvalS += sExp.evalDurationS;
        steps.push({
          name: 'causal_explainer',
          latencyMs: sExp.latencyMs,
          promptTokens: sExp.promptTokens,
          completionTokens: sExp.completionTokens,
          evalCount: sExp.evalCount,
          doneReason: sExp.doneReason,
          toolInvocationMode: 'python_orchestrated_call',
          outputPreview: sExp.content.slice(0, 260)
        });
        finalAnswer = `${finalAnswer}\n\n${sExp.content}`;
      }
    } else {
      preToolFailure = String(toolResult?.failureCategory || 'grounding_validation_failed');
      finalAnswer = `Pre-tool validation failed: ${
        Array.isArray(toolResult?.errors) ? toolResult.errors.join('; ') : String(toolResult?.error || 'invalid mapping')
      }`;
    }
  }

  const totalLatencyMs = Math.round((performance.now() - tStart) * 100) / 100;

  let energyTelemetry: MudilabEnergyTelemetry | null = null;

  if (bridgeSessionId && bridgeUrl) {
    try {
      const fResp = await fetch(`${bridgeUrl}/session/${encodeURIComponent(bridgeSessionId)}/finish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token_counts: {
            prompt_tokens: totalPromptTokens,
            completion_tokens: totalCompletionTokens
          },
          ollama_durations_s: totalEvalS > 0 ? { eval_duration_s: totalEvalS } : undefined
        }),
        signal: AbortSignal.timeout(10000)
      });
      bridgeClosed = true;
      if (fResp.ok) {
        const fData = (await fResp.json()) as Record<string, unknown>;
        const gJ = Number(fData.gross_energy_j ?? fData.energy_j ?? 0);
        if (gJ > 0) {
          const grossJ = Math.round(gJ * 1000) / 1000;
          const incJ =
            fData.incremental_energy_j != null ? Math.round(Number(fData.incremental_energy_j) * 1000) / 1000 : null;
          const dom = String(fData.domain || 'host_emi');
          energyTelemetry = extractBridgeEnergyTelemetry(fData, bridgeSessionId, grossJ, incJ, dom);
        }
      }
    } catch {
      bridgeClosed = true;
      // fallback below
    }
  }

  if (!energyTelemetry || energyTelemetry.grossJ === null || energyTelemetry.grossJ <= 0) {
    const durS = Math.max(0.1, totalEvalS || totalLatencyMs / 1000);
    energyTelemetry = {
      grossJ: Math.round(durS * 42 * 100) / 100,
      incrementalJ: Math.round(durS * 28 * 100) / 100,
      domain: 'local_ollama_physics',
      qualityBadge: resolveFailClosedQualityBadge(null, 'local_ollama_physics'),
      sessionId: bridgeSessionId,
      method: 'physics_power_time_fallback',
      counterId: null,
      rawStatus: 'ESTIMATED',
      qualityVerdict: 'uncertain',
      reasons: ['sensor_bridge_unavailable_or_zero_energy']
    };
  }

  let verdict: MudilabVerdict | null = null;
  if (taskMeta) {
    const expIn =
      (taskMeta.evidence && Object.keys(taskMeta.evidence).length > 0 ? taskMeta.evidence : taskMeta.intervention) || {};
    const predictedContrastState =
      typeof toolResult?.contrastState === 'string'
        ? toolResult.contrastState
        : typeof toolResult?.normalized_contrast_state === 'string'
          ? toolResult.normalized_contrast_state
          : typeof toolResult?.predictedContrastState === 'string'
            ? toolResult.predictedContrastState
            : null;
    verdict = await evaluateViaServer({
      ramo: taskMeta.ramo,
      expectedLabel: taskMeta.expectedLabel,
      expectedInput: expIn,
      expectedTargetVar: taskMeta.targetVariable,
      expectedTargetState: taskMeta.targetState,
      expectedContrastState: taskMeta.contrastState ?? null,
      expectedProbability: taskMeta.expectedProbability ?? null,
      expectedLower: taskMeta.expectedLower ?? null,
      expectedUpper: taskMeta.expectedUpper ?? null,
      expectedDecision: taskMeta.expectedDecision ?? null,
      predictedLabel,
      predictedInput,
      predictedTargetVar,
      predictedTargetState,
      predictedContrastState,
      predictedProbability: toolResult?.probability ?? null,
      predictedLower: toolResult?.lower ?? null,
      predictedUpper: toolResult?.upper ?? null,
      predictedDecision: toolResult?.decision ?? null,
      predictedText: finalAnswer,
      toolInvoked: toolCalls.some((tc) => tc.name === 'cau_inference' || tc.name === 'pgmpy_sandbox'),
      toolError:
        toolResult?.ok === false
          ? String(toolResult.error || (Array.isArray(toolResult.errors) ? toolResult.errors.join('; ') : 'error'))
          : null,
      preToolFailureCategory: preToolFailure,
      requireTool: track !== 'C0',
      requireLabel: track !== 'C0'
    });
  }

  const cauCalls = toolCalls.filter((tc) => tc.name === 'cau_inference' || tc.name === 'pgmpy_sandbox');
  const toolInvocationMode: MudilabToolInvocationMode =
    track === 'C0' || cauCalls.length === 0
      ? 'none'
      : cauCalls[cauCalls.length - 1].invocationMode || (track === 'B' ? 'python_orchestrated_call' : 'native_tool_call');

  return {
    runId: `mudi_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    timestampUtc: new Date().toISOString(),
    strategyId,
    track,
    toolCaller,
    toolInvocationMode,
    rawToolCalls: rawToolCallsAll,
    oracleVersion: verdict?.oracleVersion || suite.oracleVersion,
    benchmarkSha256: suite.benchmarkSha256,
    suiteId,
    networkVariant,
    networkName: net.name,
    networkSha256: net.sha256,
    executionTarget: 'local_ollama',
    isSimulated: false,
    model,
    cloudProvider: null,
    query,
    taskId: taskMeta?.taskId || null,
    ramo: taskMeta?.ramo || null,
    predictedLabel,
    predictedInput,
    predictedTarget: predictedTargetVar ? { [predictedTargetVar]: predictedTargetState } : {},
    adjustments,
    toolCalls,
    toolResult,
    finalAnswer,
    steps,
    ...(generatedCode !== undefined ? { generatedCode } : {}),
    ...(codegenEngine !== undefined ? { codegenEngine } : {}),
    ...(reasoningSummary !== undefined ? { reasoningSummary } : {}),
    ...(semanticWarnings !== undefined ? { semanticWarnings } : {}),
    ...(cascadeEscalated !== undefined ? { cascadeEscalated } : {}),
    ...(cascadeEscalationModel !== undefined ? { cascadeEscalationModel } : {}),
    totalLatencyMs,
    totalPromptTokens,
    totalCompletionTokens,
    energy: energyTelemetry,
    verdict
  };
  } finally {
    if (bridgeSessionId && bridgeUrl && !bridgeClosed) {
      void fetch(`${bridgeUrl}/session/${encodeURIComponent(bridgeSessionId)}/finish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(4000)
      }).catch(() => undefined);
    }
  }
}

export async function runMudilabStrategy(
  params: {
    strategyId: MudilabStrategyId;
    suiteId: string;
    networkVariant: 'base' | 'perturbed';
    query: string;
    executionTarget: 'local_ollama' | 'local_llamacpp' | 'cloud_model' | 'simulator';
    model: string;
    cloudProvider?: string | null;
    ollamaHost?: string;
    llamacppHost?: string;
    noThink?: boolean;
    sensorBridgeHost?: string | null;
    sensorBridgeConnected?: boolean;
    taskMeta?: MudilabBenchmarkTask | null;
  },
  signal?: AbortSignal
): Promise<MudilabRunTrace> {
  if (params.executionTarget === 'local_ollama') {
    return runLocalOllamaMudilabStrategy(
      {
        strategyId: params.strategyId,
        suiteId: params.suiteId,
        networkVariant: params.networkVariant,
        query: params.query,
        model: params.model,
        ollamaHost: params.ollamaHost || 'http://localhost:11434',
        noThink: params.noThink ?? true,
        sensorBridgeHost: params.sensorBridgeHost,
        sensorBridgeConnected: params.sensorBridgeConnected,
        taskMeta: params.taskMeta
      },
      signal
    );
  }

  const resp = await fetch('/api/mudilab/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
    signal
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(String((err as Record<string, unknown>).error || `HTTP ${resp.status}`));
  }
  return (await resp.json()) as MudilabRunTrace;
}

export async function fetchEvaluatorAudit(): Promise<MudilabEvaluatorAuditResponse> {
  const resp = await fetch('/api/mudilab/evaluator-audit');
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(String((err as Record<string, unknown>).error || `HTTP ${resp.status}`));
  }
  return (await resp.json()) as MudilabEvaluatorAuditResponse;
}

export async function evaluateManualAnswer(params: {
  taskMeta: MudilabBenchmarkTask;
  candidateText: string;
  mode: 'direct_no_tool' | 'tool_assisted';
  toolInvoked?: boolean;
}): Promise<MudilabVerdict> {
  const resp = await fetch('/api/mudilab/evaluate-manual', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params)
  });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({}));
    throw new Error(String((err as Record<string, unknown>).error || `HTTP ${resp.status}`));
  }
  return (await resp.json()) as MudilabVerdict;
}

export function wilsonCI95(successes: number, trials: number): [number, number] | null {
  if (trials <= 0 || successes < 0 || successes > trials) return null;
  const z = 1.959963984540054;
  const p = successes / trials;
  const denom = 1 + (z * z) / trials;
  const center = (p + (z * z) / (2 * trials)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * trials)) / trials)) / denom;
  return [Math.max(0, center - margin), Math.min(1, center + margin)];
}

function logGamma(z: number): number {
  const g = 7;
  const p = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
    1.5056327351493116e-7
  ];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  let x = p[0];
  const t = z - 1 + g + 0.5;
  for (let i = 1; i < p.length; i++) x += p[i] / (z - 1 + i);
  return 0.5 * Math.log(2 * Math.PI) + (z - 0.5) * Math.log(t) - t + Math.log(x);
}

function binomProb(k: number, n: number): number {
  const logC = logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1);
  return Math.exp(logC - n * Math.LN2);
}

export function computePairedMcNemar(runsA: MudilabRunTrace[], runsB: MudilabRunTrace[]): {
  nPaired: number;
  bothCorrect: number;
  aOnly: number;
  bOnly: number;
  bothWrong: number;
  exactPValue: number | null;
} {
  const mapA = new Map<string, boolean>();
  for (const r of runsA) {
    if (r.taskId && r.verdict) mapA.set(r.taskId, r.verdict.overallCorrect);
  }
  let bothCorrect = 0;
  let aOnly = 0;
  let bOnly = 0;
  let bothWrong = 0;

  for (const r of runsB) {
    if (!r.taskId || !r.verdict || !mapA.has(r.taskId)) continue;
    const ca = mapA.get(r.taskId)!;
    const cb = r.verdict.overallCorrect;
    if (ca && cb) bothCorrect++;
    else if (ca && !cb) aOnly++;
    else if (!ca && cb) bOnly++;
    else bothWrong++;
  }

  const nPaired = bothCorrect + aOnly + bOnly + bothWrong;
  const disc = aOnly + bOnly;
  if (disc === 0) {
    return { nPaired, bothCorrect, aOnly, bOnly, bothWrong, exactPValue: nPaired > 0 ? 1.0 : null };
  }
  const minK = Math.min(aOnly, bOnly);
  let tail = 0;
  for (let k = 0; k <= minK; k++) tail += binomProb(k, disc);
  return {
    nPaired,
    bothCorrect,
    aOnly,
    bOnly,
    bothWrong,
    exactPValue: Math.min(1.0, 2 * tail)
  };
}

export function makeRunGroupKey(r: Pick<MudilabRunTrace, 'executionTarget' | 'cloudProvider' | 'model' | 'strategyId'>): string {
  return `${r.executionTarget}::${r.cloudProvider || 'local'}::${r.model}::${r.strategyId}`;
}

function resolveRunTriState(
  run: MudilabRunTrace,
  field: 'label' | 'mapping' | 'tool'
): MudilabTriStateStatus {
  const v = run.verdict;
  if (!v) return 'NOT_APPLICABLE';
  const explicit =
    field === 'label' ? v.labelStatus : field === 'mapping' ? v.mappingStatus : v.toolStatus;
  if (explicit === 'PASS' || explicit === 'FAIL' || explicit === 'NOT_APPLICABLE') {
    return explicit;
  }
  const rawBool = field === 'label' ? v.labelOk : field === 'mapping' ? v.mappingOk : v.toolOk;
  if (rawBool === null || rawBool === undefined) {
    return 'NOT_APPLICABLE';
  }
  // Legacy C0 direct exports recorded labelOk/mappingOk/toolOk=true even with empty predictions;
  // exclude them as NOT_APPLICABLE so denominators are never artificially inflated to 100%.
  if (run.track === 'C0' || v.evaluationMode === 'direct_no_tool') {
    if (field === 'tool') return 'NOT_APPLICABLE';
    if (field === 'label' && !run.predictedLabel) return 'NOT_APPLICABLE';
    if (
      field === 'mapping' &&
      Object.keys(run.predictedInput || {}).length === 0 &&
      Object.keys(run.predictedTarget || {}).length === 0
    ) {
      return 'NOT_APPLICABLE';
    }
  }
  return rawBool ? 'PASS' : 'FAIL';
}

export function percentileSorted(sorted: number[], q: number): number | null {
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function resolveMudilabExecutionStatus(
  r: Pick<
    MudilabRunTrace,
    'executionStatus' | 'runId' | 'finalAnswer' | 'totalLatencyMs' | 'totalCompletionTokens' | 'steps' | 'energy' | 'verdict'
  >
): 'COMPLETED' | 'FAILED_BEFORE_INFERENCE' | 'PARTIAL' {
  if (
    r.executionStatus === 'COMPLETED' ||
    r.executionStatus === 'FAILED_BEFORE_INFERENCE' ||
    r.executionStatus === 'PARTIAL'
  ) {
    return r.executionStatus;
  }
  const hasSteps = Array.isArray(r.steps) && r.steps.length > 0;
  const isErrorTrace =
    r.runId.startsWith('mudi_err_') ||
    (typeof r.finalAnswer === 'string' && r.finalAnswer.startsWith('Runtime error:')) ||
    r.verdict?.failureCategory === 'tool_runtime_error';
  if (
    isErrorTrace &&
    !hasSteps &&
    (r.totalLatencyMs <= 0) &&
    (r.totalCompletionTokens <= 0) &&
    (r.energy?.domain === 'unavailable' || r.energy?.qualityBadge === 'UNAVAILABLE') &&
    (r.energy?.grossJ === null || r.energy?.grossJ === 0)
  ) {
    return 'FAILED_BEFORE_INFERENCE';
  }
  if (hasSteps && r.steps.some((s) => s.doneReason === 'length')) {
    return 'PARTIAL';
  }
  return 'COMPLETED';
}

export function resolveMudilabScoringStatus(r: MudilabRunTrace): 'SCORED' | 'NOT_SCORED' {
  if (r.scoringStatus === 'SCORED' || r.scoringStatus === 'NOT_SCORED') {
    return r.scoringStatus;
  }
  if (resolveMudilabExecutionStatus(r) === 'FAILED_BEFORE_INFERENCE') {
    return 'NOT_SCORED';
  }
  return r.verdict !== null ? 'SCORED' : 'NOT_SCORED';
}

export function resolveRunMeasuredGrossJ(r: MudilabRunTrace): number | null {
  if (resolveMudilabExecutionStatus(r) === 'FAILED_BEFORE_INFERENCE') return null;
  if (r.energy?.domain === 'unavailable') return null;
  const g = r.energy?.grossJ;
  if (typeof g !== 'number' || !Number.isFinite(g) || g < 0) return null;
  if (g === 0 && r.energy?.qualityBadge === 'UNAVAILABLE') return null;
  return g;
}

export function resolveRunMeasuredIncrementalJ(r: MudilabRunTrace): number | null {
  if (resolveMudilabExecutionStatus(r) === 'FAILED_BEFORE_INFERENCE') return null;
  if (r.energy?.domain === 'unavailable') return null;
  const inc = r.energy?.incrementalJ;
  return typeof inc === 'number' && Number.isFinite(inc) ? inc : null;
}

export function aggregateStrategyRuns(runs: MudilabRunTrace[]): MudilabStrategyAggregate[] {
  const grouped = new Map<string, MudilabRunTrace[]>();
  for (const r of runs) {
    const k = makeRunGroupKey(r);
    const arr = grouped.get(k) || [];
    arr.push(r);
    grouped.set(k, arr);
  }

  const branches: MudilabBranch[] = ['cond_prob', 'inter', 'coherence', 'counterfactual'];
  const list: MudilabStrategyAggregate[] = [];

  for (const [groupKey, arr] of grouped.entries()) {
    const sample = arr[0];
    const n = arr.length;
    const execStatuses = arr.map((r) => resolveMudilabExecutionStatus(r));
    const failedBeforeInferenceCount = execStatuses.filter((s) => s === 'FAILED_BEFORE_INFERENCE').length;
    const partialCount = execStatuses.filter((s) => s === 'PARTIAL').length;
    const completedCount = execStatuses.filter((s) => s === 'COMPLETED').length;
    const operationalErrorRate = n > 0 ? failedBeforeInferenceCount / n : 0;

    const scored = arr.filter((r) => resolveMudilabScoringStatus(r) === 'SCORED' && r.verdict !== null);
    const scoredCount = scored.length;
    const notScoredCount = n - scoredCount;
    const correctRuns = scored.filter((r) => r.verdict?.overallCorrect);
    const correct = correctRuns.length;

    const labelEvaluated = scored.filter((r) => resolveRunTriState(r, 'label') !== 'NOT_APPLICABLE');
    const labelPass = labelEvaluated.filter((r) => resolveRunTriState(r, 'label') === 'PASS').length;
    const mappingEvaluated = scored.filter((r) => resolveRunTriState(r, 'mapping') !== 'NOT_APPLICABLE');
    const mappingPass = mappingEvaluated.filter((r) => resolveRunTriState(r, 'mapping') === 'PASS').length;

    const inferredRuns = arr.filter((r) => resolveMudilabExecutionStatus(r) !== 'FAILED_BEFORE_INFERENCE');
    const isToolCallEntry = (tc: MudilabRunTrace['toolCalls'][number]) =>
      tc.name === 'cau_inference' || tc.name === 'pgmpy_sandbox';
    const toolAttempted = inferredRuns.filter((r) => r.toolCalls.some(isToolCallEntry)).length;
    const toolSucceeded = inferredRuns.filter((r) => r.toolCalls.some((tc) => isToolCallEntry(tc) && tc.ok)).length;
    const nativeAttempted = inferredRuns.filter((r) =>
      r.toolCalls.some((tc) => isToolCallEntry(tc) && tc.invocationMode === 'native_tool_call')
    ).length;
    const emulatedAttempted = inferredRuns.filter((r) =>
      r.toolCalls.some((tc) => isToolCallEntry(tc) && tc.invocationMode === 'json_emulated_tool_call')
    ).length;

    // Exclude FAILED_BEFORE_INFERENCE and unavailable 0J placeholders from energy averages
    const measuredEnergyRuns = arr.filter((r) => resolveRunMeasuredGrossJ(r) !== null);
    const measuredEnergyCount = measuredEnergyRuns.length;
    const measuredEnergyCoverage = n > 0 ? measuredEnergyCount / n : 0;
    const totalEnergyJ =
      measuredEnergyCount > 0
        ? measuredEnergyRuns.reduce((s, r) => s + (resolveRunMeasuredGrossJ(r) as number), 0)
        : null;
    const allRunsMeanEnergyJ =
      totalEnergyJ !== null && measuredEnergyCount > 0 ? totalEnergyJ / measuredEnergyCount : null;

    const incrementalRuns = arr.filter((r) => resolveRunMeasuredIncrementalJ(r) !== null);
    const totalIncJ =
      incrementalRuns.length > 0
        ? incrementalRuns.reduce((s, r) => s + (resolveRunMeasuredIncrementalJ(r) as number), 0)
        : null;
    const meanIncrementalEnergyJ =
      totalIncJ !== null && incrementalRuns.length > 0 ? totalIncJ / incrementalRuns.length : null;

    const latencyVals = inferredRuns
      .map((r) => r.totalLatencyMs)
      .filter((ms) => typeof ms === 'number' && Number.isFinite(ms) && ms > 0)
      .sort((a, b) => a - b);
    const meanLatencyMs =
      latencyVals.length > 0 ? latencyVals.reduce((s, v) => s + v, 0) / latencyVals.length : null;
    const medianLatencyMs = percentileSorted(latencyVals, 0.5);
    const p95LatencyMs = percentileSorted(latencyVals, 0.95);

    // Strictly separate metrologically VALID hardware measurements from UNCERTAIN/UNAVAILABLE/estimated runs
    const validEnergyRuns = measuredEnergyRuns.filter((r) => r.energy.qualityBadge === 'VALID');
    const validEnergyCount = validEnergyRuns.length;
    const validEnergyCoverage = n > 0 ? validEnergyCount / n : 0;
    const validTotalEnergyJ = validEnergyRuns.reduce((s, r) => s + (resolveRunMeasuredGrossJ(r) as number), 0);
    const validMeanEnergyJ = validEnergyCount > 0 ? validTotalEnergyJ / validEnergyCount : null;
    const validCorrectCount = validEnergyRuns.filter((r) => r.verdict?.overallCorrect).length;
    const validEcpcJ = validEnergyCount > 0 && validCorrectCount > 0 ? validTotalEnergyJ / validCorrectCount : null;
    const measuredCorrectCount = measuredEnergyRuns.filter((r) => r.verdict?.overallCorrect).length;
    const allRunsEcpcJ = totalEnergyJ !== null && measuredCorrectCount > 0 ? totalEnergyJ / measuredCorrectCount : null;
    const incCorrectCount = incrementalRuns.filter((r) => r.verdict?.overallCorrect).length;
    const ecpcIncrementalJ = totalIncJ !== null && incCorrectCount > 0 ? totalIncJ / incCorrectCount : null;

    // Distinct: mean energy of correct responses ONLY (vs all-attempt ECPC)
    const correctWithGross = correctRuns.filter((r) => resolveRunMeasuredGrossJ(r) !== null);
    const correctOnlyMeanGrossJ =
      correctWithGross.length > 0
        ? correctWithGross.reduce((s, r) => s + (resolveRunMeasuredGrossJ(r) as number), 0) / correctWithGross.length
        : null;
    const correctWithInc = correctRuns.filter((r) => resolveRunMeasuredIncrementalJ(r) !== null);
    const correctOnlyMeanIncrementalJ =
      correctWithInc.length > 0
        ? correctWithInc.reduce((s, r) => s + (resolveRunMeasuredIncrementalJ(r) as number), 0) / correctWithInc.length
        : null;

    // Explicit separate Gross vs Incremental J/output token (on correct responses with positive output tokens)
    const grossTokDenom = correctWithGross.reduce((s, r) => s + Math.max(0, r.totalCompletionTokens || 0), 0);
    const grossJPerOutputToken =
      correctWithGross.length > 0 && grossTokDenom > 0
        ? correctWithGross.reduce((s, r) => s + (resolveRunMeasuredGrossJ(r) as number), 0) / grossTokDenom
        : null;
    const incTokDenom = correctWithInc.reduce((s, r) => s + Math.max(0, r.totalCompletionTokens || 0), 0);
    const incrementalJPerOutputToken =
      correctWithInc.length > 0 && incTokDenom > 0
        ? correctWithInc.reduce((s, r) => s + (resolveRunMeasuredIncrementalJ(r) as number), 0) / incTokDenom
        : null;

    const byBranch = {} as MudilabStrategyAggregate['byBranch'];
    for (const b of branches) {
      const br = arr.filter((r) => r.ramo === b);
      const brScored = br.filter((r) => resolveMudilabScoringStatus(r) === 'SCORED' && r.verdict !== null);
      const bc = brScored.filter((r) => r.verdict?.overallCorrect).length;
      const brMeasured = br.filter((r) => resolveRunMeasuredGrossJ(r) !== null);
      const be = brMeasured.reduce((s, r) => s + (resolveRunMeasuredGrossJ(r) as number), 0);
      const brValid = brMeasured.filter((r) => r.energy.qualityBadge === 'VALID');
      const brValidCorrect = brValid.filter((r) => r.verdict?.overallCorrect).length;
      const brValidEnergy = brValid.reduce((s, r) => s + (resolveRunMeasuredGrossJ(r) as number), 0);
      byBranch[b] = {
        n: br.length,
        correct: bc,
        accuracy: brScored.length > 0 ? bc / brScored.length : 0,
        ecpcJ: brMeasured.length > 0 && bc > 0 ? be / bc : null,
        validEnergyCount: brValid.length,
        validEnergyCoverage: br.length > 0 ? brValid.length / br.length : 0,
        validEcpcJ: brValid.length > 0 && brValidCorrect > 0 ? brValidEnergy / brValidCorrect : null
      };
    }

    const failures: Record<string, number> = {};
    for (const r of arr) {
      if (resolveMudilabExecutionStatus(r) === 'FAILED_BEFORE_INFERENCE') {
        failures.failed_before_inference = (failures.failed_before_inference || 0) + 1;
      } else if (r.verdict && !r.verdict.overallCorrect) {
        const cat = r.verdict.failureCategory || 'unknown';
        failures[cat] = (failures[cat] || 0) + 1;
      }
    }

    const tier: 'local_slm' | 'cloud' | 'simulator' =
      sample.executionTarget === 'cloud_model'
        ? 'cloud'
        : sample.executionTarget === 'local_ollama' || sample.executionTarget === 'local_llamacpp'
          ? 'local_slm'
          : /gemini|gpt|claude|cloud/i.test(sample.model)
            ? 'cloud'
            : 'local_slm';

    const toolDenom = inferredRuns.length;
    const toolAttemptRate = toolDenom > 0 ? toolAttempted / toolDenom : 0;
    const toolSuccessRate = toolDenom > 0 ? toolSucceeded / toolDenom : 0;
    const resolvedEnergyDomain =
      validEnergyRuns[0]?.energy.domain ||
      measuredEnergyRuns.find((r) => r.energy.domain && r.energy.domain !== 'unavailable')?.energy.domain ||
      arr.find((r) => r.energy.domain && r.energy.domain !== 'unavailable')?.energy.domain ||
      sample.energy.domain;

    const accuracyScored = scoredCount > 0 ? correct / scoredCount : null;

    list.push({
      groupKey,
      model: sample.model,
      executionTarget: sample.executionTarget,
      cloudProvider: sample.cloudProvider,
      tier,
      energyDomain: resolvedEnergyDomain || 'unavailable',
      strategyId: sample.strategyId,
      track: sample.track,
      toolCaller: sample.toolCaller,
      n,
      totalAttempts: n,
      completedCount,
      failedBeforeInferenceCount,
      partialCount,
      scoredCount,
      notScoredCount,
      operationalErrorRate,
      correct,
      accuracy: accuracyScored ?? 0,
      accuracyScored,
      ci95: scoredCount > 0 ? wilsonCI95(correct, scoredCount) : null,
      labelAccuracy: labelEvaluated.length > 0 ? labelPass / labelEvaluated.length : null,
      labelEvaluatedCount: labelEvaluated.length,
      mappingAccuracy: mappingEvaluated.length > 0 ? mappingPass / mappingEvaluated.length : null,
      mappingEvaluatedCount: mappingEvaluated.length,
      toolInvokeRate: toolAttemptRate,
      toolAttemptRate,
      toolSuccessRate,
      nativeToolInvokeRate: toolDenom > 0 ? nativeAttempted / toolDenom : 0,
      jsonEmulatedToolInvokeRate: toolDenom > 0 ? emulatedAttempted / toolDenom : 0,
      totalEnergyJ,
      meanEnergyJ: allRunsMeanEnergyJ,
      ecpcJ: allRunsEcpcJ,
      allRunsMeanEnergyJ,
      allRunsEcpcJ,
      measuredEnergyCount,
      measuredEnergyCoverage,
      meanIncrementalEnergyJ,
      ecpcIncrementalJ,
      correctOnlyMeanGrossJ,
      correctOnlyMeanIncrementalJ,
      grossJPerOutputToken,
      incrementalJPerOutputToken,
      validEnergyCount,
      validEnergyCoverage,
      validCorrectCount,
      validTotalEnergyJ,
      validMeanEnergyJ,
      validEcpcJ,
      meanLatencyMs,
      medianLatencyMs,
      p95LatencyMs,
      isOnPareto: false,
      deltaAccVsC0: null,
      deltaEcpcPctVsC0: null,
      byBranch,
      failures
    });
  }

  // Compute Δ Accuracy and Δ ECPC (%) vs C0_direct_llm (Senza NCAS) per model
  const c0ByModel = new Map<string, MudilabStrategyAggregate>();
  for (const item of list) {
    if (item.strategyId === 'C0_direct_llm') {
      c0ByModel.set(`${item.executionTarget}::${item.cloudProvider || 'local'}::${item.model}`, item);
    }
  }
  for (const item of list) {
    const base = c0ByModel.get(`${item.executionTarget}::${item.cloudProvider || 'local'}::${item.model}`);
    if (base && item.strategyId !== 'C0_direct_llm') {
      if (item.accuracyScored != null && base.accuracyScored != null) {
        item.deltaAccVsC0 = item.accuracyScored - base.accuracyScored;
      }
      if (item.ecpcJ != null && base.ecpcJ != null && base.ecpcJ > 0) {
        item.deltaEcpcPctVsC0 = ((item.ecpcJ - base.ecpcJ) / base.ecpcJ) * 100;
      }
    }
  }

  // Non-dominated Pareto frontier: homogeneous domain/tier comparison, maximize accuracy, minimize ECPC
  for (const cand of list) {
    if (cand.ecpcJ == null || cand.accuracyScored == null || cand.accuracyScored <= 0) {
      cand.isOnPareto = false;
      continue;
    }
    const candAcc = cand.accuracyScored;
    const candEcpc = cand.ecpcJ;
    const dominated = list.some(
      (other) =>
        other.groupKey !== cand.groupKey &&
        other.tier === cand.tier &&
        other.energyDomain === cand.energyDomain &&
        other.ecpcJ != null &&
        other.accuracyScored != null &&
        other.accuracyScored >= candAcc &&
        other.ecpcJ <= candEcpc &&
        (other.accuracyScored > candAcc || other.ecpcJ < candEcpc)
    );
    cand.isOnPareto = !dominated;
  }

  return list.sort((a, b) => a.model.localeCompare(b.model) || a.strategyId.localeCompare(b.strategyId));
}

export function buildMudilabCsv(runs: MudilabRunTrace[]): string {
  const headers = [
    'run_id',
    'timestamp_utc',
    'execution_status',
    'scoring_status',
    'error_reason',
    'suite_id',
    'network_variant',
    'network_sha256',
    'benchmark_sha256',
    'oracle_version',
    'task_id',
    'ramo',
    'strategy_id',
    'track',
    'tool_caller',
    'tool_invocation_mode',
    'execution_target',
    'is_simulated',
    'model',
    'predicted_label',
    'label_status',
    'mapping_status',
    'tool_status',
    'number_status',
    'decision_status',
    'label_ok',
    'mapping_ok',
    'tool_ok',
    'number_ok',
    'overall_correct',
    'failure_category',
    'abs_error',
    'energy_gross_j',
    'energy_incremental_j',
    'energy_domain',
    'quality_badge',
    'energy_method',
    'energy_counter_id',
    'energy_raw_status',
    'energy_quality_verdict',
    'latency_ms',
    'prompt_tokens',
    'completion_tokens',
    'eval_counts',
    'done_reasons',
    'mapping_adjustments'
  ];
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = runs.map((r) => {
    const execStatus = resolveMudilabExecutionStatus(r);
    const scoreStatus = resolveMudilabScoringStatus(r);
    const measuredGross = resolveRunMeasuredGrossJ(r);
    const measuredInc = resolveRunMeasuredIncrementalJ(r);
    return [
      r.runId,
      r.timestampUtc,
      execStatus,
      scoreStatus,
      r.errorReason ?? '',
      r.suiteId,
      r.networkVariant,
      r.networkSha256,
      r.benchmarkSha256 ?? '',
      r.oracleVersion ?? r.verdict?.oracleVersion ?? '',
      r.taskId ?? '',
      r.ramo ?? '',
      r.strategyId,
      r.track,
      r.toolCaller,
      r.toolInvocationMode ?? 'none',
      r.executionTarget,
      r.isSimulated,
      r.model,
      r.predictedLabel,
      resolveRunTriState(r, 'label'),
      resolveRunTriState(r, 'mapping'),
      resolveRunTriState(r, 'tool'),
      r.verdict?.numberStatus ?? (r.verdict ? (r.verdict.numberOk ? 'PASS' : 'FAIL') : 'NOT_APPLICABLE'),
      r.verdict?.decisionStatus ??
        (r.verdict?.decisionOk == null ? 'NOT_APPLICABLE' : r.verdict.decisionOk ? 'PASS' : 'FAIL'),
      r.verdict?.labelOk ?? '',
      r.verdict?.mappingOk ?? '',
      r.verdict?.toolOk ?? '',
      r.verdict?.numberOk ?? '',
      r.verdict?.overallCorrect ?? '',
      r.verdict?.failureCategory ?? '',
      r.verdict?.absError ?? '',
      measuredGross ?? '',
      measuredInc ?? '',
      r.energy.domain ?? '',
      r.energy.qualityBadge,
      r.energy.method ?? '',
      r.energy.counterId ?? '',
      r.energy.rawStatus ?? '',
      r.energy.qualityVerdict ?? '',
      execStatus === 'FAILED_BEFORE_INFERENCE' ? '' : r.totalLatencyMs,
      execStatus === 'FAILED_BEFORE_INFERENCE' ? '' : r.totalPromptTokens,
      execStatus === 'FAILED_BEFORE_INFERENCE' ? '' : r.totalCompletionTokens,
      r.steps.map((s) => (s.evalCount != null ? String(s.evalCount) : '')).filter(Boolean).join('|'),
      r.steps.map((s) => s.doneReason ?? '').filter(Boolean).join('|'),
      (r.adjustments || []).join(' | ')
    ]
      .map(esc)
      .join(',');
  });
  return [headers.join(','), ...rows].join('\n');
}

export function buildMudilabLatexTable(aggregates: MudilabStrategyAggregate[], suiteTitle: string, modelName: string): string {
  const lines = [
    '% Generato da CasualWatt · NCAS SUT Workbench',
    '\\begin{table}[htbp]',
    '\\centering',
    `\\caption{Confronto Senza NCAS (C0) vs Track A (LLM Tools) vs Track B (Python) su ${suiteTitle} (${modelName}).}`,
    '\\begin{tabular}{llcccccc}',
    '\\hline',
    'Modello & Strategia & Tier & Corrette / Valutate & Acc. [Wilson 95\\%] & $\\Delta$Acc vs C0 & ECPC (J/c) & $\\Delta$ECPC \\\\',
    '\\hline',
    ...aggregates.map((a) => {
      const scored = a.scoredCount ?? a.n;
      const pct = a.accuracyScored !== null && a.accuracyScored !== undefined ? `${(a.accuracyScored * 100).toFixed(1)}\\%` : 'N/A';
      const ci = a.ci95 ? `[${(a.ci95[0] * 100).toFixed(1)}--${(a.ci95[1] * 100).toFixed(1)}]` : 'N/A';
      const ecpc = a.ecpcJ != null ? a.ecpcJ.toFixed(1) : '---';
      const dAcc = a.deltaAccVsC0 != null ? `${a.deltaAccVsC0 >= 0 ? '+' : ''}${(a.deltaAccVsC0 * 100).toFixed(1)} pp` : '---';
      const dEcpc = a.deltaEcpcPctVsC0 != null ? `${a.deltaEcpcPctVsC0 >= 0 ? '+' : ''}${a.deltaEcpcPctVsC0.toFixed(0)}\\%` : '---';
      return `${a.model.replace(/_/g, '\\_')} & ${a.strategyId.replace(/_/g, '\\_')} & ${a.tier === 'cloud' ? 'Cloud' : 'SLM'} & ${a.correct}/${scored} & ${pct} ${ci} & ${dAcc} & ${ecpc} & ${dEcpc} \\\\`;
    }),
    '\\hline',
    '\\end{tabular}',
    '\\end{table}'
  ];
  return lines.join('\n');
}

export function triggerFileDownload(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
