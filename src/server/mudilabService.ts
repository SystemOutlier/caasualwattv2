import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Express, Request, Response } from 'express';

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

export interface MudilabCloudAdapter {
  generateText: (params: {
    provider: string;
    model: string;
    prompt: string;
    maxOutputTokens?: number;
    temperature?: number;
  }) => Promise<{
    text: string;
    promptTokens: number;
    completionTokens: number;
    latencyMs: number;
    resolvedModel: string;
  }>;
  estimateCloudEnergy?: (params: {
    provider: string;
    model: string;
    promptTokens: number;
    completionTokens: number;
    durationS: number;
  }) => Promise<Record<string, unknown> | null>;
  getBridgeUrl?: () => string | null;
}

export const MUDILAB_STRATEGIES = [
  {
    id: 'C0_direct_llm' as MudilabStrategyId,
    track: 'C0' as const,
    toolCaller: 'none' as const,
    shortLabel: 'C0 · Senza NCAS (Diretto)',
    title: 'C0 · Baseline Diretta LLM (Senza NCAS / Zero-Tool)',
    description:
      'Il modello risponde direttamente senza alcun motore causale né tool: baseline indispensabile per misurare il guadagno di accuratezza e la riduzione di ECPC introdotti da NCAS.',
    llmSteps: '1 passo diretto (zero tool)'
  },
  {
    id: 'A1_llm_tools_fixed' as MudilabStrategyId,
    track: 'A' as const,
    toolCaller: 'llm' as const,
    shortLabel: 'A1 · LLM Tools (Fixed)',
    title: 'A1 · LLM Tool-Calling (Original Schema Fixed)',
    description:
      'Il modello invoca nativamente read_graph() e cau_inference() via Ollama /api/chat (o Cloud tool-call) con le sole correzioni di firma.',
    llmSteps: '1–3 turni tool-call'
  },
  {
    id: 'A2_llm_tools_typed' as MudilabStrategyId,
    track: 'A' as const,
    toolCaller: 'llm' as const,
    shortLabel: 'A2 · LLM Tools (Typed)',
    title: 'A2 · LLM Tool-Calling (Typed & Guided)',
    description:
      'Il modello invoca tool tipizzati (zero eval), guidato dal catalogo compatto BIF e dalle regole di disambiguazione.',
    llmSteps: '1–3 turni tool-call'
  },
  {
    id: 'B1_py_number_only' as MudilabStrategyId,
    track: 'B' as const,
    toolCaller: 'python' as const,
    shortLabel: 'B1 · Python (2-Step)',
    title: 'B1 · Python-Orchestrated (2-Step Solo Numero)',
    description:
      'Il modello classifica ed estrae JSON strutturato; Python normalizza gli stati canonici e invoca il motore causale, senza prosa finale.',
    llmSteps: '2 passi (Classifica + Estrai)'
  },
  {
    id: 'B2_py_explained' as MudilabStrategyId,
    track: 'B' as const,
    toolCaller: 'python' as const,
    shortLabel: 'B2 · Python (3-Step)',
    title: 'B2 · Python-Orchestrated (3-Step + Spiegazione)',
    description:
      'Identica a B1, ma aggiunge il terzo passo di spiegazione causale per misurare il costo energetico della prosa in J/corretta.',
    llmSteps: '3 passi (+ Relatore)'
  },
  {
    id: 'B3_py_single_pass' as MudilabStrategyId,
    track: 'B' as const,
    toolCaller: 'python' as const,
    shortLabel: 'B3 · Python (1-Pass)',
    title: 'B3 · Python-Orchestrated (Single-Pass + Auto-Repair)',
    description:
      'Una sola chiamata JSON produce label, input e output insieme; Python normalizza e tenta 1 riparazione tracciata solo se necessaria.',
    llmSteps: '1 passo (+ max 1 repair)'
  },
  {
    id: 'B4_py_pgmpy_codegen' as MudilabStrategyId,
    track: 'B' as const,
    toolCaller: 'python' as const,
    shortLabel: 'B4 · Python Code-Gen (pgmpy)',
    title: 'B4 · Python Code-Gen Sandbox (pgmpy · Tutti i 4 rami)',
    description:
      'Il modello genera codice Python eseguibile su reti BIF (pgmpy + mudilab_pgmpy_helper per cond_prob, do(), coerenza e controfattuali PNS); la sandbox AST-validata esegue il calcolo esatto.',
    llmSteps: '1 passo code-gen + sandbox AST'
  },
  {
    id: 'B5_py_constrained_verified' as MudilabStrategyId,
    track: 'B' as const,
    toolCaller: 'python' as const,
    shortLabel: 'B5 · Constrained + Verified',
    title: 'B5 · GBNF Schema-Constrained + Reasoning-First + Verificatore Simbolico',
    description:
      'Schema-linking deterministico (<1ms), JSON Schema piatto compilato dal BIF (GBNF enum-constrained su Ollama) con campo reasoning-first, convenzione fattuale PNS esplicita e verificatore simbolico pre-solver con micro-repair mirato.',
    llmSteps: '1 passo GBNF (+ max 1 semantic repair)'
  },
  {
    id: 'B6_py_energy_cascade' as MudilabStrategyId,
    track: 'B' as const,
    toolCaller: 'python' as const,
    shortLabel: 'B6 · Cascade Energy-Aware',
    title: 'B6 · Cascata Neuro-Simbolica Energy-Aware (SLM -> Modello Forte su Confidenza)',
    description:
      'Esegue prima B5 sul modello leggero; scala automaticamente al modello forte (es. qwen3:14b locale o 120B cloud) solo quando il verificatore simbolico rileva conflitti irrisolti, ottimizzando la frontiera di Pareto Accuratezza/ECPC.',
    llmSteps: 'B5 SLM (+ escalation condizionata)'
  }
];

export const ORIGINAL_BUG_AUDIT = [
  {
    id: 'BUG-01',
    file: 'mudilab_sut/original_ref/agents.py',
    lines: '1–13, 35–68',
    category: 'Dipendenze & Client',
    severity: 'bloccante' as const,
    status: 'risolto' as const,
    symptom: "ModuleNotFoundError: No module named 'client' e simboli gpt5/small non definiti.",
    rootCause: 'Sezione #CLIENTS vuota e dipendenza da SDK proprietari Azure Foundry / OpenAI /v1.',
    fixApplied: 'Layer di trasporto agnostico con Ollama nativo /api/chat e proxy Cloud server-side.',
    regressionTest: 'mudilab_sut/strategies/runner.py'
  },
  {
    id: 'BUG-02',
    file: 'mudilab_sut/original_ref/tools.py · funtions.py',
    lines: 'tools:41–43 · funtions:6',
    category: 'Portabilità & I/O',
    severity: 'bloccante' as const,
    status: 'risolto' as const,
    symptom: 'IOError [pyAgrum] e FileNotFoundError: DATI.csv su qualsiasi altra macchina.',
    rootCause: "Percorso Windows hardcoded 'C:/Users/Samsung/Documents/DOTTORATO/.../insurance_grafo.bif' e path relativo case-sensitive.",
    fixApplied: 'Risoluzione relativa al package mudilab_sut/data/ con verifica SHA-256 della rete.',
    regressionTest: 'test_bug02_bug03_zero_arg_read_graph_and_default_path'
  },
  {
    id: 'BUG-03',
    file: 'mudilab_sut/original_ref/tools.py',
    lines: '21, 39–41',
    category: 'Schema Tool LLM',
    severity: 'bloccante' as const,
    status: 'risolto' as const,
    symptom: '14/15 fallimenti nei test storici di tool-calling (modelli inventano URL o path fittizi).',
    rootCause: 'read_graph(path: str) senza default e path default solo nel corpo di cau_inference.',
    fixApplied: 'read_graph() a zero argomenti obbligatori e cau_inference con parametri tipizzati.',
    regressionTest: 'test_bug02_bug03_zero_arg_read_graph_and_default_path'
  },
  {
    id: 'BUG-04',
    file: 'mudilab_sut/original_ref/tools.py',
    lines: '45',
    category: 'Sicurezza & Parsing',
    severity: 'critica' as const,
    status: 'risolto' as const,
    symptom: 'SyntaxError su recinzioni Markdown e rischio Remote Code Execution.',
    rootCause: 'Valutazione diretta del testo LLM tramite eval(features).',
    fixApplied: 'Rimozione completa di eval(); parser JSON sicuro + normalizzatore canonico tracciato.',
    regressionTest: 'test_bug04_markdown_fences_and_natural_language_state_without_eval'
  },
  {
    id: 'BUG-05',
    file: 'mudilab_sut/original_ref/agents.py · tools.py',
    lines: 'agents:24 · tools:63',
    category: 'Logica & Routing',
    severity: 'bloccante' as const,
    status: 'risolto' as const,
    symptom: '0% esecuzione sulle query controfattuali del notebook FINAL.ipynb.',
    rootCause: "Classificatore limita le etichette a 4 classi senza counterfactual; tools.py controlla 'conterfactual' (refuso).",
    fixApplied: 'Tassonomia unificata {backward_reasoning, intervention, coherence, counterfactual} con alias legacy.',
    regressionTest: 'test_bug05_bug07_counterfactual_reachable_and_no_unbound_local'
  },
  {
    id: 'BUG-06',
    file: 'mudilab_sut/original_ref/tools.py',
    lines: '74–77, 94–97',
    category: 'Logica Inferenza',
    severity: 'alta' as const,
    status: 'risolto' as const,
    symptom: 'Evidenze 2 e 3 scartate silenziosamente in coherence; crash con >2 interventi.',
    rootCause: 'if list(input_.keys()) == 2 confronta una lista con un intero (sempre False).',
    fixApplied: 'Iterazione completa su tutte le evidenze e mutilazione strutturale do() multi-variabile.',
    regressionTest: 'test_bug06_multi_evidence_coherence_and_intervention'
  },
  {
    id: 'BUG-07',
    file: 'mudilab_sut/original_ref/funtions.py',
    lines: '24–51, 109–148, 166–182',
    category: 'Crash & Semantica',
    severity: 'bloccante' as const,
    status: 'risolto' as const,
    symptom: 'UnboundLocalError: col_nox in g_bin; Py calcolato su CSV invece che sul BIF; apici rotti in node_descr.',
    rootCause: 'Variabili non definite nei rami dim=1/2, dipendenza empirica in cobound e stringhe malformate.',
    fixApplied: 'Bound Tian-Pearl esatti su BIF (161/161 verificati contro pyAgrum) e catalogo generato dal BIF.',
    regressionTest: 'test_cross_check_all_161_insurance_ground_truth_rows'
  }
];

export const HISTORICAL_321_AUDIT = {
  source: 'Google Drive (MUDILAB_run/risultati_misura + confronto_valutatori_20261103)',
  variant: 'b_composta (legacy Track B)',
  model: 'llama3.2:3b (Ollama locale)',
  totalRuns: 321,
  totalCorrect: 109,
  overallAccuracy: 109 / 321,
  overallEcpcJ: 915.749,
  totalEnergyApproxJ: 99816.6,
  splits: [
    { split: 'dev', n: 81, correct: 32, accuracy: 32 / 81, ecpcJ: 797.412 },
    { split: 'held-out', n: 240, correct: 77, accuracy: 77 / 240, ecpcJ: 964.929 }
  ],
  branches: [
    { branch: 'cond_prob', n: 81, correct: 39, accuracy: 39 / 81, ecpcJ: 522.828 },
    { branch: 'inter', n: 80, correct: 24, accuracy: 24 / 80, ecpcJ: 865.933 },
    { branch: 'counterfactual', n: 80, correct: 26, accuracy: 26 / 80, ecpcJ: 1119.58 },
    { branch: 'coherence', n: 80, correct: 20, accuracy: 20 / 80, ecpcJ: 1476.745 }
  ],
  phaseAccuracy: {
    classification: { ok: 321, total: 321 },
    translation: { ok: 109, total: 321 },
    calculatorGivenMapping: { ok: 109, total: 109 }
  },
  failureTaxonomyAll321: [
    { category: 'Bloccati pre-tool (citazione letterale / stato non canonico)', count: 124, sharePct: 58.5 },
    { category: 'Silenziosi post-gate (variabile o stato sbagliato ma sintatticamente valido)', count: 88, sharePct: 41.5 }
  ],
  failureTaxonomyHeldOut163: [
    { category: 'Mappatura semantica errata (numero plausibile ma sbagliato)', count: 61, sharePct: 37.4 },
    { category: 'Rifiuto rigido per citazione letterale mancante', count: 54, sharePct: 33.1 },
    { category: "Stato in linguaggio naturale (es. 'fifty thousand dollars')", count: 42, sharePct: 25.8 },
    { category: 'Evidenze insufficienti / altro controllo', count: 6, sharePct: 3.7 }
  ],
  evaluatorDiscrepancy: {
    publishedCorrect: 109,
    hardenedPassiCorrect: 90,
    gapRows: 19,
    explanation:
      'Tutte le 19 righe di scarto appartengono alla classe negativa di coherence (expected_decision=non_compatibile vs "NOT strongly compatible"); ulteriori 90 righe erano scartate senza normalizzazione del campo tool_calls.'
  }
};

interface PythonSpec {
  cmd: string;
  prefixArgs: string[];
}

let cachedWorkingPython: PythonSpec | null = null;

async function resolveWorkingPython(): Promise<PythonSpec> {
  if (cachedWorkingPython) return cachedWorkingPython;
  const envOverride = (process.env.CASUALWATT_PYTHON || process.env.PYTHON || '').trim();
  const candidates: PythonSpec[] = [];
  if (envOverride) {
    candidates.push({ cmd: envOverride, prefixArgs: [] });
  }
  if (process.platform === 'win32') {
    candidates.push(
      { cmd: 'python', prefixArgs: [] },
      { cmd: 'py', prefixArgs: ['-3'] },
      { cmd: 'python3', prefixArgs: [] }
    );
  } else {
    candidates.push(
      { cmd: 'python3', prefixArgs: [] },
      { cmd: 'python', prefixArgs: [] },
      { cmd: 'py', prefixArgs: [] }
    );
  }

  for (const c of candidates) {
    try {
      await new Promise<void>((resolve, reject) => {
        try {
          const p = spawn(c.cmd, [...c.prefixArgs, '--version'], { stdio: 'ignore' });
          p.on('error', (err) => reject(err));
          p.on('close', (code) => {
            if (code === 0) resolve();
            else reject(new Error(`exit ${code}`));
          });
        } catch (syncErr) {
          reject(syncErr);
        }
      });
      cachedWorkingPython = c;
      return c;
    } catch {
      // try next
    }
  }

  return process.platform === 'win32'
    ? { cmd: 'python', prefixArgs: [] }
    : { cmd: 'python3', prefixArgs: [] };
}

interface PythonWorker {
  proc: ReturnType<typeof spawn>;
  busy: boolean;
  buffer: string;
  pending: {
    resolve: (value: unknown) => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
  } | null;
}

let activeWorker: PythonWorker | null = null;
let bridgeQueue: Promise<unknown> = Promise.resolve();
const serverSuiteCache = new Map<string, Record<string, unknown>>();

function destroyWorker(reason?: Error): void {
  const w = activeWorker;
  activeWorker = null;
  if (!w) return;
  if (w.pending) {
    clearTimeout(w.pending.timer);
    w.pending.reject(reason || new Error('Python worker closed'));
    w.pending = null;
  }
  try {
    w.proc.kill('SIGKILL');
  } catch {
    // ignore
  }
}

async function ensurePythonWorker(): Promise<PythonWorker> {
  if (activeWorker && !activeWorker.proc.killed && activeWorker.proc.exitCode === null) {
    return activeWorker;
  }
  const py = await resolveWorkingPython();
  const proc = spawn(py.cmd, [...py.prefixArgs, '-u', '-m', 'mudilab_sut.fixed_core.api_bridge', '--worker'], {
    cwd: process.cwd(),
    env: { ...process.env, PYTHONPATH: process.cwd(), PYTHONIOENCODING: 'utf-8' },
    stdio: ['pipe', 'pipe', 'pipe']
  });

  const worker: PythonWorker = { proc, busy: false, buffer: '', pending: null };
  activeWorker = worker;

  proc.stdout?.on('data', (chunk: Buffer) => {
    worker.buffer += chunk.toString('utf8');
    const nl = worker.buffer.indexOf('\n');
    if (nl === -1) return;
    const line = worker.buffer.slice(0, nl).trim();
    worker.buffer = worker.buffer.slice(nl + 1);
    const pending = worker.pending;
    if (!pending) return;
    worker.pending = null;
    clearTimeout(pending.timer);
    try {
      pending.resolve(JSON.parse(line));
    } catch (err) {
      pending.reject(new Error(`Invalid JSON from mudilab_sut worker: ${line.slice(0, 300)} (${String(err)})`));
    }
  });

  let errBuf = '';
  proc.stderr?.on('data', (chunk: Buffer) => {
    errBuf = (errBuf + chunk.toString('utf8')).slice(-1000);
  });
  proc.on('error', (err) => {
    if (activeWorker === worker) destroyWorker(err);
  });
  proc.on('close', (code) => {
    if (activeWorker === worker) {
      destroyWorker(new Error(errBuf.trim() || `mudilab_sut worker exited with code ${code}`));
    }
  });

  return worker;
}

async function runPythonBridge<T = Record<string, unknown>>(payload: Record<string, unknown>, timeoutMs = 25000): Promise<T> {
  const exec = async (): Promise<T> => {
    const worker = await ensurePythonWorker();
    return new Promise<T>((resolve, reject) => {
      if (!worker.proc.stdin) {
        reject(new Error('Python worker stdin unavailable'));
        return;
      }
      const timer = setTimeout(() => {
        destroyWorker(new Error(`mudilab_sut worker timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      worker.pending = {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer
      };
      worker.proc.stdin.write(JSON.stringify(payload) + '\n', 'utf8');
    });
  };

  const next = bridgeQueue.then(exec, exec);
  bridgeQueue = next.catch(() => undefined);
  return next;
}

async function getCachedSuiteDetail(suiteId: string): Promise<Record<string, unknown>> {
  const cached = serverSuiteCache.get(suiteId);
  if (cached) return cached;
  const detail = await runPythonBridge<Record<string, unknown>>({ action: 'suite_detail', suiteId });
  serverSuiteCache.set(suiteId, detail);
  return detail;
}

const CLASSIFIER_SYSTEM = `You are an expert in causal inference on Bayesian Networks.
Classify the user query into EXACTLY ONE of these 4 labels:
- backward_reasoning: conditional probability of a variable given observed evidence (e.g. "Given that X, how likely is it that Y?").
- intervention: probability of Y after intervening / setting / forcing variable X ("If we intervene / set X ...").
- coherence: checking if conditions/evidences are compatible or conflicting with a target state.
- counterfactual: counterfactual "what if X had been A rather than B" or Tian-Pearl Probability of Necessity and Sufficiency (PNS) bound.
Reply with ONLY the single label word.`;

const DISAMBIGUATION_RULES = `Disambiguation rules:
- Distinguish closely related variables carefully (e.g. for Insurance: "damage to this car" -> ThisCarDam, "accident severity / no accident" -> Accident; "driving quality" -> DrivQuality, "driving skill" -> DrivingSkill; "repair cost for this car" -> ThisCarCost, "other car cost" -> OtherCarCost, "injury liability cost" -> ILiCost, "medical cost" -> MedCost, "total property cost" -> PropCost).
- Use ONLY exact variable names and exact state names listed in the network catalog.`;

type ToolInvocationMode =
  | 'none'
  | 'native_tool_call'
  | 'json_emulated_tool_call'
  | 'python_orchestrated_call'
  | 'python_codegen_sandbox'
  | 'python_constrained_verified';

function buildB5StaticPrefix(compactDesc: string): string {
  // KV-cache prefix alignment: keep the ~1,200-token static network catalog and rules FIRST
  // so local Ollama / llama.cpp reuses the KV cache across queries (and micro-repairs!)
  // on the same network variant, avoiding redundant CPU prefill (~32.7W GEMM).
  return `${CLASSIFIER_SYSTEM}

FULL NETWORK CATALOG:
${compactDesc}

${DISAMBIGUATION_RULES}
- COUNTERFACTUAL CONVENTION (Tian-Pearl / Li-Pearl 2024 PNS): Queries asking "We observed that X=x and Y=y. What would P(Y=y) be if the world had been such that X=x'?" OR "(Tian-Pearl / Li-Pearl) Probability of Necessity and Sufficiency (PNS) bounds that X=x (rather than x') ..." MUST have label "counterfactual" (NEVER "intervention"). Put the OBSERVED/PRIMARY cause X=x in "input_pairs" (NEVER the alternative/flipped state x'). When X is non-binary (3+ states, e.g. LOW/AVG/HIGH) and the query specifies "(rather than X=x')", ALSO include "contrast_state": "<ExactAlternativeStateName>" (e.g. "AVG").
- COHERENCE ROLE CONVENTION: For "Are the conditions compatible when <EVIDENCE> and we test whether <TARGET>?" put <EVIDENCE> in "input_pairs" and <TARGET> in "target_var"/"target_state". For "Is it coherent that <TARGET> given that <EVIDENCE>?" put <EVIDENCE> in "input_pairs" and <TARGET> in "target_var"/"target_state".
- Include ALL observed/intervened clauses from the query in "input_pairs" (e.g. "given that A and that B" -> 2 entries in input_pairs).
- Map "good student" / "not a good student" strictly to GoodStudent ("True"/"False"), NOT DrivingSkill.

Return ONLY valid JSON matching this EXACT key order (put "reasoning" FIRST; include "contrast_state" for non-binary counterfactuals):
{"reasoning": "<1-2 concise sentences mapping each query clause to its exact BIF node & state>", "label": "<backward_reasoning|intervention|coherence|counterfactual>", "input_pairs": [{"var": "<ExactNodeName>", "state": "<ExactStateName>"}], "target_var": "<ExactTargetNodeName>", "target_state": "<ExactTargetStateName>", "contrast_state": "<ExactAlternativeStateNameOrEmpty>"}`;
}

function buildB5ConstrainedPrompt(compactDesc: string, linkingBlock: string, query: string): string {
  return `${buildB5StaticPrefix(compactDesc)}

CANDIDATE NODES LINKED TO THIS QUERY (prefer these when semantically matching):
${linkingBlock || '(use full catalog above)'}

Query: ${query}`;
}

function buildB5RepairPrompt(
  compactDesc: string,
  linkingBlock: string,
  query: string,
  issues: string[],
  hints: string[]
): string {
  // Shares the EXACT same byte-for-byte static prefix as buildB5ConstrainedPrompt
  // so even the rare micro-repair pass benefits from 100% KV-cache reuse.
  return `${buildB5StaticPrefix(compactDesc)}

CANDIDATE NODES LINKED TO THIS QUERY (prefer these when semantically matching):
${linkingBlock || '(use full catalog above)'}

PREVIOUS EXTRACTION TRIGGERED DETERMINISTIC VERIFICATION DIAGNOSTICS:
DIAGNOSTICS:
- ${issues.join('\n- ')}
${hints.length > 0 ? `\nCORRECTION RULES:\n- ${hints.join('\n- ')}\n` : ''}
Query: ${query}
Return ONLY corrected JSON with "reasoning" FIRST.`;
}

function buildB4CodegenPrompt(compactDesc: string, query: string): string {
  return `You are a Python causal inference code generator working with certified Bayesian Network (.bif) files.
Write a short, self-contained Python script using \`mudilab_pgmpy_helper\` (or \`pgmpy.readwrite.BIFReader\`, \`pgmpy.inference.VariableElimination\`, \`pgmpy.inference.CausalInference\`) to answer the causal query EXACTLY.

Network catalog:
${compactDesc}

${DISAMBIGUATION_RULES}

Choose the EXACT helper function matching the Pearl causal branch of the query:
1. Conditional probability P(Y=y | X=x) -> \`compute_cond_prob(model, target_var, target_state, evidence_dict)\`
2. Intervention P(Y=y | do(X=x)) -> \`compute_intervention(model, target_var, target_state, do_dict)\`
3. Coherence check (evidence compatibility >= 0.60) -> \`compute_coherence(model, target_var, target_state, evidence_dict)\`
4. Counterfactual Tian-Pearl / Li-Pearl PNS bounds -> \`compute_counterfactual_pns(model, target_var, target_state, cause_var, cause_state, alt_cause_state=None)\` — IMPORTANT: ALWAYS pass the OBSERVED/PRIMARY state as \`cause_state\` (NEVER the hypothetical flipped state). For non-binary causes (3+ states, e.g. LOW/AVG/HIGH) with "(rather than X=x')", ALSO pass \`alt_cause_state="x'"\`. Do NOT pass \`factual_cause_state\` or \`factual_target_state\`.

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

interface ChatStepResult {
  content: string;
  toolCalls: Array<{
    name: string;
    arguments: Record<string, unknown>;
    invocationMode: ToolInvocationMode;
    rawToolCall?: unknown;
  }>;
  rawToolCalls: unknown[];
  invocationMode: ToolInvocationMode;
  promptTokens: number;
  completionTokens: number;
  evalCount: number | null;
  doneReason: string | null;
  latencyMs: number;
}

const serverThinkSupportCache = new Map<string, boolean>();

async function callOllamaNativeChat(params: {
  host: string;
  model: string;
  messages: Array<Record<string, unknown>>;
  tools?: Array<Record<string, unknown>>;
  jsonMode?: boolean;
  jsonSchema?: Record<string, unknown>;
  noThink?: boolean;
  numPredict?: number;
  temperature?: number;
  timeoutMs?: number;
}): Promise<ChatStepResult> {
  const url = `${params.host.replace(/\/$/, '')}/api/chat`;
  const cacheKey = `${url}::${params.model}`;
  const disableThink = params.noThink !== false;
  let tryNoThink = disableThink && serverThinkSupportCache.get(cacheKey) !== false;
  let tryTools = Boolean(params.tools && params.tools.length > 0);
  let trySchema = Boolean(params.jsonSchema);
  let usedToolsFallback = false;
  const baseTokens = params.numPredict ?? 512;
  const maxTokens = disableThink
    ? baseTokens
    : baseTokens <= 128
      ? 1024
      : baseTokens <= 384
        ? 1536
        : Math.max(baseTokens, 2048);
  const stepTimeoutMs = params.timeoutMs ?? (disableThink ? 150_000 : 180_000);

  const makeBody = (withTools: boolean, withNoThink: boolean, withSchema: boolean): Record<string, unknown> => {
    const b: Record<string, unknown> = {
      model: params.model,
      messages: params.messages,
      stream: false,
      keep_alive: '10m',
      options: { temperature: params.temperature ?? 0, num_predict: maxTokens, num_ctx: 4096 }
    };
    if (withNoThink) b.think = false;
    if (withTools && params.tools && params.tools.length > 0) b.tools = params.tools;
    if (withSchema && params.jsonSchema) b.format = params.jsonSchema;
    else if (params.jsonMode || params.jsonSchema) b.format = 'json';
    return b;
  };

  const t0 = performance.now();
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, stepTimeoutMs);

  let data: Record<string, unknown>;
  try {
    let resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(makeBody(tryTools, tryNoThink, trySchema)),
      signal: controller.signal
    });

    for (let retry = 0; retry < 3 && resp.status === 400; retry++) {
      const errTxt = await resp.clone().text().catch(() => '');
      let changed = false;
      if (trySchema && /format|schema|grammar|invalid/i.test(errTxt)) {
        trySchema = false;
        changed = true;
      } else if (tryNoThink && /think|unknown field|invalid option/i.test(errTxt)) {
        serverThinkSupportCache.set(cacheKey, false);
        tryNoThink = false;
        changed = true;
      } else if (tryTools && /does not support tools|tool/i.test(errTxt)) {
        usedToolsFallback = true;
        tryTools = false;
        changed = true;
      }
      if (!changed) break;
      resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(makeBody(tryTools, tryNoThink, trySchema)),
        signal: controller.signal
      });
    }

    if (!resp.ok) {
      const errTxt = await resp.text().catch(() => '');
      throw new Error(`Ollama /api/chat failed (${resp.status}): ${errTxt.slice(0, 260)}`);
    }
    data = (await resp.json()) as Record<string, unknown>;
  } catch (err) {
    if (timedOut) {
      throw new Error(`Ollama /api/chat timed out after ${Math.round(stepTimeoutMs / 1000)}s on ${params.model}`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }

  const latencyMs = Math.round((performance.now() - t0) * 100) / 100;
  const msg = (data.message && typeof data.message === 'object' ? data.message : {}) as Record<string, unknown>;
  const rawTcs = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
  let toolCalls: ChatStepResult['toolCalls'] = rawTcs.map((tc) => {
    const fn = (tc && typeof tc === 'object' && 'function' in tc ? (tc as Record<string, unknown>).function : {}) as Record<string, unknown>;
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
    return { name: String(fn.name || ''), arguments: args, invocationMode: 'native_tool_call' as const, rawToolCall: tc };
  });

  const content = String(msg.content || '');
  let invocationMode: ToolInvocationMode = toolCalls.length > 0 ? 'native_tool_call' : 'none';
  if (toolCalls.length === 0 && (params.tools?.length || usedToolsFallback)) {
    const emulated = parseToolEnvelopeFromCloudText(content);
    if (emulated.length > 0) {
      toolCalls = emulated.map((e) => ({ ...e, invocationMode: 'json_emulated_tool_call' as const }));
      invocationMode = 'json_emulated_tool_call';
    }
  }

  return {
    content,
    toolCalls,
    rawToolCalls: rawTcs,
    invocationMode,
    promptTokens: Number(data.prompt_eval_count || 0),
    completionTokens: Number(data.eval_count || 0),
    evalCount: typeof data.eval_count === 'number' ? data.eval_count : null,
    doneReason: typeof data.done_reason === 'string' ? data.done_reason : null,
    latencyMs
  };
}

async function callLlamaServerChat(params: {
  host: string;
  model: string;
  messages: Array<Record<string, unknown>>;
  tools?: Array<Record<string, unknown>>;
  jsonMode?: boolean;
  jsonSchema?: Record<string, unknown>;
  llguidanceGrammar?: string;
  useLlguidance?: boolean;
  noThink?: boolean;
  numPredict?: number;
  temperature?: number;
  timeoutMs?: number;
}): Promise<ChatStepResult> {
  const rawHost = String(params.host || 'http://127.0.0.1:8081').trim();
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawHost);
  } catch {
    throw new Error(`Invalid llama-server host URL: ${rawHost}`);
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error(`Unsupported llama-server protocol: ${parsedUrl.protocol}`);
  }
  const base = rawHost.replace(/\/$/, '');
  const url = `${base}/v1/chat/completions`;
  const t0 = performance.now();

  let tryLlguidance = Boolean(params.llguidanceGrammar && params.useLlguidance !== false);
  let trySchema = Boolean(params.jsonSchema);
  let tryJsonObj = Boolean(params.jsonMode);
  let tryNoThinkKwargs = Boolean(params.noThink);
  let tryTools = Boolean(params.tools && params.tools.length > 0);
  let usedToolsFallback = false;

  const makeBody = () => {
    const body: Record<string, unknown> = {
      model: params.model,
      messages: params.messages,
      temperature: params.temperature ?? 0,
      max_tokens: params.numPredict ?? 512,
      cache_prompt: true,
      stream: false
    };
    if (tryNoThinkKwargs) {
      body.chat_template_kwargs = { enable_thinking: false };
    }
    if (tryTools && params.tools && params.tools.length > 0) {
      body.tools = params.tools;
    } else if (tryLlguidance && params.llguidanceGrammar) {
      const lark = params.llguidanceGrammar.startsWith('%llguidance')
        ? params.llguidanceGrammar
        : `%llguidance\n${params.llguidanceGrammar}`;
      body.grammar = lark;
    } else if (trySchema && params.jsonSchema) {
      body.response_format = {
        type: 'json_schema',
        json_schema: {
          name: 'b5_causal_extract',
          strict: true,
          schema: params.jsonSchema
        }
      };
    } else if (tryJsonObj) {
      body.response_format = { type: 'json_object' };
    }
    return body;
  };

  const stepTimeoutMs = Math.max(15_000, params.timeoutMs ?? 150_000);
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, stepTimeoutMs);

  // NOTE: llama-server `/v1/chat/completions` with `--jinja` runs `common_chat_templates_apply`,
  // which overwrites `params["grammar"]` with `chat_params.grammar` and can silently ignore
  // top-level `grammar: "%llguidance..."` when `response_format` is absent.
  // Executing llguidance via `/apply-template` + raw `/completion` guarantees the Lark CFG
  // reaches `llama_grammar_init_impl` directly, falling back cleanly to `/v1/chat/completions`
  // `json_schema` (GBNF) if `/apply-template` or `%llguidance` is unsupported.
  if (tryLlguidance && !tryTools && params.llguidanceGrammar) {
    const lark = params.llguidanceGrammar.startsWith('%llguidance')
      ? params.llguidanceGrammar
      : `%llguidance\n${params.llguidanceGrammar}`;
    try {
      const tplBody: Record<string, unknown> = { messages: params.messages };
      if (tryNoThinkKwargs) {
        tplBody.chat_template_kwargs = { enable_thinking: false };
      }
      let tplResp = await fetch(`${base}/apply-template`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(tplBody),
        signal: controller.signal
      });
      if (!tplResp.ok && tryNoThinkKwargs) {
        tplResp = await fetch(`${base}/apply-template`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ messages: params.messages }),
          signal: controller.signal
        });
      }
      if (tplResp.ok) {
        const tplData = (await tplResp.json()) as Record<string, unknown>;
        const renderedPrompt = typeof tplData.prompt === 'string' ? tplData.prompt : '';
        if (renderedPrompt) {
          const compResp = await fetch(`${base}/completion`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              prompt: renderedPrompt,
              grammar: lark,
              temperature: params.temperature ?? 0,
              n_predict: params.numPredict ?? 512,
              cache_prompt: true,
              stream: false,
              stop: ['<|im_end|>', '<|endoftext|>', '<|eot_id|>', '</s>']
            }),
            signal: controller.signal
          });
          if (compResp.ok) {
            const compData = (await compResp.json()) as Record<string, unknown>;
            clearTimeout(timer);
            const latencyMs = Math.round((performance.now() - t0) * 100) / 100;
            const content = String(compData.content || '');
            const timings = (compData.timings && typeof compData.timings === 'object' ? compData.timings : {}) as Record<string, unknown>;
            const promptTokens = Number(compData.tokens_evaluated ?? ((Number(timings.prompt_n || 0) + Number(timings.cache_n || 0)) || 0));
            const completionTokens = Number(compData.tokens_predicted ?? timings.predicted_n ?? 0);
            const stopType = typeof compData.stop_type === 'string'
              ? compData.stop_type
              : compData.stopped_eos
                ? 'stop'
                : compData.stopped_limit
                  ? 'length'
                  : null;
            return {
              content,
              toolCalls: [],
              rawToolCalls: [],
              invocationMode: 'none',
              promptTokens,
              completionTokens,
              evalCount: completionTokens > 0 ? completionTokens : null,
              doneReason: stopType,
              latencyMs
            };
          }
        }
      }
      // Graceful fallback to /v1/chat/completions `json_schema` (GBNF)
      tryLlguidance = false;
    } catch (err) {
      if (timedOut) {
        clearTimeout(timer);
        throw new Error(`llama-server timed out after ${Math.round(stepTimeoutMs / 1000)}s on ${params.model}`);
      }
      tryLlguidance = false;
    }
  }

  let data: Record<string, unknown>;
  try {
    let resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(makeBody()),
      signal: controller.signal
    });

    for (let retry = 0; retry < 4 && (resp.status === 400 || resp.status === 500); retry++) {
      const errTxt = await resp.clone().text().catch(() => '');
      let changed = false;
      if (tryLlguidance && /llguidance|grammar|lark|unsupported|parse/i.test(errTxt)) {
        // Graceful fallback when llama-server was built without -DLLAMA_LLGUIDANCE=ON
        tryLlguidance = false;
        changed = true;
      } else if (tryNoThinkKwargs && /chat_template_kwargs|enable_thinking|unknown|invalid/i.test(errTxt)) {
        tryNoThinkKwargs = false;
        changed = true;
      } else if (trySchema && /response_format|json_schema|schema|grammar/i.test(errTxt)) {
        trySchema = false;
        changed = true;
      } else if (tryTools && /tool/i.test(errTxt)) {
        usedToolsFallback = true;
        tryTools = false;
        changed = true;
      } else if (tryJsonObj && /response_format|json_object/i.test(errTxt)) {
        tryJsonObj = false;
        changed = true;
      }
      if (!changed) break;
      resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(makeBody()),
        signal: controller.signal
      });
    }

    if (!resp.ok) {
      const errTxt = await resp.text().catch(() => '');
      throw new Error(`llama-server /v1/chat/completions failed (${resp.status}): ${errTxt.slice(0, 260)}`);
    }
    data = (await resp.json()) as Record<string, unknown>;
  } catch (err) {
    if (timedOut) {
      throw new Error(`llama-server timed out after ${Math.round(stepTimeoutMs / 1000)}s on ${params.model}`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }

  const latencyMs = Math.round((performance.now() - t0) * 100) / 100;
  const choices = Array.isArray(data.choices) ? (data.choices as Array<Record<string, unknown>>) : [];
  const firstChoice = choices[0] || {};
  const msg = (firstChoice.message && typeof firstChoice.message === 'object'
    ? firstChoice.message
    : {}) as Record<string, unknown>;
  const rawTcs = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
  let toolCalls: ChatStepResult['toolCalls'] = rawTcs.map((tc) => {
    const fn = (tc && typeof tc === 'object' && 'function' in tc
      ? (tc as Record<string, unknown>).function
      : {}) as Record<string, unknown>;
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
    return { name: String(fn.name || ''), arguments: args, invocationMode: 'native_tool_call' as const, rawToolCall: tc };
  });

  const content = String(msg.content || '');
  let invocationMode: ToolInvocationMode = toolCalls.length > 0 ? 'native_tool_call' : 'none';
  if (toolCalls.length === 0 && (params.tools?.length || usedToolsFallback)) {
    const emulated = parseToolEnvelopeFromCloudText(content);
    if (emulated.length > 0) {
      toolCalls = emulated.map((e) => ({ ...e, invocationMode: 'json_emulated_tool_call' as const }));
      invocationMode = 'json_emulated_tool_call';
    }
  }

  const usage = (data.usage && typeof data.usage === 'object' ? data.usage : {}) as Record<string, unknown>;
  const timings = (data.timings && typeof data.timings === 'object' ? data.timings : {}) as Record<string, unknown>;
  const promptTokens = Number(usage.prompt_tokens ?? ((Number(timings.prompt_n || 0) + Number(timings.cache_n || 0)) || 0));
  const completionTokens = Number(usage.completion_tokens ?? timings.predicted_n ?? 0);
  const finishReason = typeof firstChoice.finish_reason === 'string' ? firstChoice.finish_reason : null;

  return {
    content,
    toolCalls,
    rawToolCalls: rawTcs,
    invocationMode,
    promptTokens,
    completionTokens,
    evalCount: completionTokens > 0 ? completionTokens : null,
    doneReason: finishReason,
    latencyMs
  };
}

function buildTypedTools() {
  return [
    {
      type: 'function',
      function: {
        name: 'read_graph',
        description: 'Inspect the active Bayesian Network nodes, legal states, and causal arcs. Takes no arguments.',
        parameters: { type: 'object', properties: {}, required: [] }
      }
    },
    {
      type: 'function',
      function: {
        name: 'cau_inference',
        description: 'Compute exact causal inference on the active Bayesian Network.',
        parameters: {
          type: 'object',
          properties: {
            label: {
              type: 'string',
              enum: ['backward_reasoning', 'intervention', 'coherence', 'counterfactual']
            },
            input_vars: {
              type: 'object',
              description: 'Map of evidence or intervention variable name -> exact BIF state.'
            },
            output_var: { type: 'string', description: 'Exact target variable name.' },
            output_val: { type: 'string', description: 'Exact target state name.' },
            contrast_state: {
              type: 'string',
              description: 'Optional alternative cause state x0 for Li & Pearl (2024) non-binary pairwise PNS counterfactuals.'
            }
          },
          required: ['label', 'input_vars', 'output_var', 'output_val']
        }
      }
    }
  ];
}

function extractServerClassifierLabel(raw: string): string {
  const clean = String(raw || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, ' ')
    .replace(/<think>[\s\S]*$/gi, ' ')
    .trim();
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
        // fallback below
      }
    }
  }
  const tokenMatch = clean
    .toLowerCase()
    .match(/\b(counterfactual|conterfactual|backward_reasoning|intervention|coherence|cond_prob|inter|influence)\b/);
  if (tokenMatch) return tokenMatch[1];
  return clean.toLowerCase().replace(/[^a-z_]/g, '').slice(0, 40);
}

function parseToolEnvelopeFromCloudText(text: string): Array<{ name: string; arguments: Record<string, unknown> }> {
  const clean = text.replace(/<think>[\s\S]*?<\/think>/gi, ' ').replace(/<think>[\s\S]*$/gi, ' ').trim();
  const match = clean.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/i);
  const raw = match ? match[1] : clean.slice(clean.indexOf('{'), clean.lastIndexOf('}') + 1);
  if (!raw || !raw.startsWith('{')) return [];
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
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

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) / 0xffffffff;
}

export function registerMudilabRoutes(app: Express, cloudAdapter: MudilabCloudAdapter): void {
  app.get('/api/mudilab/overview', async (_req: Request, res: Response) => {
    try {
      const catalog = await runPythonBridge<Record<string, unknown>>({ action: 'catalog' });
      const bugLogPath = path.resolve(process.cwd(), 'mudilab_sut/docs/REGISTRO_PROBLEMI_E_MODIFICHE_ORIGINALI.md');
      const reportPath = path.resolve(process.cwd(), 'docs/Relazione_MUDILab_Audit_e_Disegno_Sperimentale.md');
      const [bugLogMarkdown, thesisReportMarkdown] = await Promise.all([
        fs.readFile(bugLogPath, 'utf8').catch(() => ''),
        fs.readFile(reportPath, 'utf8').catch(() => '')
      ]);
      res.json({
        ...catalog,
        strategies: MUDILAB_STRATEGIES,
        originalBugAudit: ORIGINAL_BUG_AUDIT,
        historical321Audit: HISTORICAL_321_AUDIT,
        bugLogMarkdown,
        thesisReportMarkdown
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load NCAS overview' });
    }
  });

  app.get('/api/mudilab/suite/:suiteId', async (req: Request, res: Response) => {
    try {
      const suiteId = String(req.params.suiteId || 'insurance_161');
      const detail = await getCachedSuiteDetail(suiteId);
      res.json(detail);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to load suite' });
    }
  });

  app.post('/api/mudilab/probe', async (req: Request, res: Response) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const out = await runPythonBridge<Record<string, unknown>>({
        action: 'probe',
        suiteId: body.suiteId || 'insurance_161',
        networkVariant: body.networkVariant || 'base',
        label: body.label || 'backward_reasoning',
        inputVars: body.inputVars || {},
        outputVar: body.outputVar,
        outputVal: body.outputVal
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Causal probe failed' });
    }
  });

  app.post('/api/mudilab/certify', async (req: Request, res: Response) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const out = await runPythonBridge<Record<string, unknown>>(
        {
          action: 'certify',
          suiteName: body.suiteName || 'uploaded_bn',
          bifText: body.bifText || '',
          csvText: body.csvText || null,
          save: Boolean(body.save)
        },
        30000
      );
      if (body.save) serverSuiteCache.clear();
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Certification failed' });
    }
  });

  app.get('/api/mudilab/evaluator-audit', async (_req: Request, res: Response) => {
    try {
      const out = await runPythonBridge<Record<string, unknown>>({ action: 'audit_evaluator' });
      res.json(out);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Evaluator audit failed' });
    }
  });

  app.post('/api/mudilab/evaluate-manual', async (req: Request, res: Response) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const taskMeta = (body.taskMeta && typeof body.taskMeta === 'object' ? body.taskMeta : null) as Record<string, unknown> | null;
      if (!taskMeta) {
        res.status(400).json({ error: 'taskMeta is required.' });
        return;
      }
      const mode = String(body.mode || 'direct_no_tool');
      const requireTool = mode === 'tool_assisted';
      const expIn = (taskMeta.evidence && Object.keys(taskMeta.evidence as Record<string, string>).length > 0
        ? taskMeta.evidence
        : taskMeta.intervention) || {};

      const out = await runPythonBridge<Record<string, unknown>>({
        action: 'evaluate',
        ramo: taskMeta.ramo,
        expectedLabel: taskMeta.expectedLabel,
        expectedInput: expIn,
        expectedTargetVar: taskMeta.targetVariable,
        expectedTargetState: taskMeta.targetState,
        expectedProbability: taskMeta.expectedProbability ?? null,
        expectedLower: taskMeta.expectedLower ?? null,
        expectedUpper: taskMeta.expectedUpper ?? null,
        expectedDecision: taskMeta.expectedDecision ?? null,
        predictedLabel: body.predictedLabel ?? taskMeta.expectedLabel,
        predictedInput: body.predictedInput ?? expIn,
        predictedTargetVar: body.predictedTargetVar ?? taskMeta.targetVariable,
        predictedTargetState: body.predictedTargetState ?? taskMeta.targetState,
        predictedText: String(body.candidateText || ''),
        toolInvoked: requireTool ? Boolean(body.toolInvoked ?? true) : false,
        requireTool,
        requireLabel: requireTool
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Manual evaluation failed' });
    }
  });

  app.post('/api/mudilab/normalize-infer', async (req: Request, res: Response) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const out = await runPythonBridge<Record<string, unknown>>({
        action: 'normalize_and_infer',
        suiteId: String(body.suiteId || 'insurance_161'),
        networkVariant: String(body.networkVariant || 'base'),
        rawLabel: body.rawLabel ?? null,
        rawPayload: body.rawPayload ?? {},
        query: typeof body.query === 'string' ? body.query : '',
        runSemanticVerify: Boolean(body.runSemanticVerify)
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Normalize & infer failed' });
    }
  });

  app.post('/api/mudilab/prepare-b5', async (req: Request, res: Response) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const out = await runPythonBridge<Record<string, unknown>>({
        action: 'prepare_b5_context',
        suiteId: String(body.suiteId || 'insurance_161'),
        networkVariant: String(body.networkVariant || 'base'),
        query: String(body.query || '')
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Prepare B5 context failed' });
    }
  });

  app.post('/api/mudilab/execute-pgmpy', async (req: Request, res: Response) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const out = await runPythonBridge<Record<string, unknown>>(
        {
          action: 'execute_pgmpy_script',
          suiteId: String(body.suiteId || 'insurance_161'),
          networkVariant: String(body.networkVariant || 'base'),
          code: String(body.code || ''),
          timeoutSec: Number(body.timeoutSec || 12)
        },
        30000
      );
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'pgmpy sandbox execution failed' });
    }
  });

  app.post('/api/mudilab/evaluate', async (req: Request, res: Response) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const out = await runPythonBridge<Record<string, unknown>>({
        action: 'evaluate',
        ...body
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Evaluation failed' });
    }
  });

  app.post('/api/mudilab/run', async (req: Request, res: Response) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const strategyId = String(body.strategyId || 'B1_py_number_only') as MudilabStrategyId;
    const strategyMeta = MUDILAB_STRATEGIES.find((s) => s.id === strategyId);
    if (!strategyMeta) {
      res.status(400).json({ error: `Unsupported strategyId: ${strategyId}` });
      return;
    }

    const suiteId = String(body.suiteId || 'insurance_161');
    const networkVariant = String(body.networkVariant || 'base');
    const query = String(body.query || '').trim();
    const executionTarget = String(body.executionTarget || 'simulator') as
      | 'local_ollama'
      | 'local_llamacpp'
      | 'cloud_model'
      | 'simulator';
    const model = String(body.model || 'llama3.2:3b');
    const cloudProvider = body.cloudProvider ? String(body.cloudProvider) : '';
    const ollamaHost = String(body.ollamaHost || 'http://localhost:11434');
    const llamacppHost = String(body.llamacppHost || 'http://127.0.0.1:8081');
    const useLlguidance = body.useLlguidance !== false;
    const noThink = body.noThink !== false;
    const captureBaselinePost = body.captureBaselinePost === true;
    const cascadeModelOverride = typeof body.cascadeModel === 'string' && body.cascadeModel.trim() ? body.cascadeModel.trim() : '';
    const taskMeta = (body.taskMeta && typeof body.taskMeta === 'object' ? body.taskMeta : null) as Record<string, unknown> | null;

    if (!query) {
      res.status(400).json({ error: 'Query must be non-empty.' });
      return;
    }

    let bridgeSessionId: string | null = null;
    let bridgeClosed = false;
    const bridgeUrl = cloudAdapter.getBridgeUrl?.() || null;

    const NON_MEASURED_DOMAIN_RE = /simulated|physics|estimated|cloud|unavailable|modelled|heuristic/i;
    const NON_MEASURED_METHOD_RE =
      /simulated|physics|estimated|cloud|unavailable|modelled|heuristic|fallback|mock|unknown|none/i;
    const hasVerifiableHardwareProvenance = (fData: Record<string, unknown>): boolean => {
      const containers: Record<string, unknown>[] = [fData];
      if (fData.provenance && typeof fData.provenance === 'object' && !Array.isArray(fData.provenance)) {
        containers.push(fData.provenance as Record<string, unknown>);
      }
      if (fData.measurement && typeof fData.measurement === 'object' && !Array.isArray(fData.measurement)) {
        containers.push(fData.measurement as Record<string, unknown>);
      }
      const nonEmpty = (v: unknown): string | null => {
        if (typeof v !== 'string') return null;
        const t = v.trim();
        return t.length > 0 ? t : null;
      };
      let hasMeasuredMethod = false;
      let hasSensorId = false;
      for (const obj of containers) {
        for (const k of ['method', 'energy_calculation_method', 'energy_method', 'measurement_method', 'sensor_method']) {
          const m = nonEmpty(obj[k]);
          if (m) {
            if (NON_MEASURED_METHOD_RE.test(m)) return false;
            hasMeasuredMethod = true;
          }
        }
        for (const k of ['counter_id', 'sensor_id', 'hardware_source', 'device_id']) {
          const id = nonEmpty(obj[k]);
          if (id && !NON_MEASURED_METHOD_RE.test(id)) hasSensorId = true;
        }
      }
      return hasMeasuredMethod || hasSensorId;
    };
    const mapBridgeQualityBadge = (
      fData: Record<string, unknown> | null,
      domain: string
    ): 'VALID' | 'UNCERTAIN' | 'UNAVAILABLE' => {
      const cleanDomain = String(domain || '').trim().toLowerCase();
      if (!cleanDomain || cleanDomain === 'unavailable') return 'UNAVAILABLE';
      if (NON_MEASURED_DOMAIN_RE.test(cleanDomain)) return 'UNCERTAIN';
      if (!fData) return 'UNCERTAIN';
      const raw = String(fData.raw_status ?? fData.quality_badge ?? '').trim().toUpperCase();
      const verdict = String(fData.quality_verdict ?? '').trim().toLowerCase();
      if (raw === 'UNAVAILABLE' || verdict === 'unavailable') {
        return 'UNAVAILABLE';
      }
      if (
        raw === 'INVALID' ||
        raw === 'INCONCLUSIVE' ||
        raw === 'QUALIFIED' ||
        verdict === 'uncertain' ||
        verdict === 'inconclusive' ||
        verdict === 'invalid'
      ) {
        return 'UNCERTAIN';
      }
      if ((verdict === 'valid' || raw === 'VALID') && hasVerifiableHardwareProvenance(fData)) return 'VALID';
      return 'UNCERTAIN';
    };

    try {
      const suiteDetail = await getCachedSuiteDetail(suiteId);
      const netSummary = (networkVariant === 'perturbed' ? suiteDetail.perturbedNetwork : suiteDetail.baseNetwork) as Record<string, unknown>;
      const compactDesc = String(netSummary.compactDescription || '');

      // Optional live Sensor Bridge session wrap for local Ollama / llama-server runs
      if ((executionTarget === 'local_ollama' || executionTarget === 'local_llamacpp') && bridgeUrl) {
        try {
          const bResp = await fetch(`${bridgeUrl.replace(/\/$/, '')}/session/begin`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              profile_id: `mudilab:${strategyId}:${taskMeta?.taskId || 'custom'}`,
              baseline_protocol: 'baseline_v2',
              environment_mode: 'real_world',
              execution_mode: captureBaselinePost ? 'benchmark_headless' : 'live_interactive',
              ui_active: !captureBaselinePost,
              web_server_active: true,
              capture_post: captureBaselinePost,
              cooldown_s: captureBaselinePost ? 3.0 : 0.0,
              baseline_blocks: captureBaselinePost ? 2 : 1,
              baseline_max_blocks: captureBaselinePost ? 3 : 2,
              min_samples: captureBaselinePost ? 6 : 3,
              sample_interval_s: captureBaselinePost ? 0.5 : 0.25,
              min_duration_s: captureBaselinePost ? 3.0 : 0.75,
              max_duration_s: captureBaselinePost ? 5.0 : 1.5,
              record_curve: false
            }),
            signal: AbortSignal.timeout(captureBaselinePost ? 30000 : 10000)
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

      const steps: Array<{
        name: string;
        latencyMs: number;
        promptTokens: number;
        completionTokens: number;
        outputPreview: string;
        doneReason?: string | null;
        evalCount?: number | null;
        toolInvocationMode?: ToolInvocationMode;
      }> = [];
      const toolCalls: Array<{
        caller: 'llm' | 'python';
        name: string;
        args: Record<string, unknown>;
        ok: boolean;
        error?: string;
        invocationMode?: ToolInvocationMode;
        rawToolCall?: unknown;
      }> = [];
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

      if (executionTarget === 'simulator') {
        // Explicit deterministic dry-run mode (clearly flagged isSimulated=true):
        // Executes the REAL certified causal engine (`mudilab_sut`) with realistic calibrated strategy profiles
        // so the full A/B comparator, Pareto chart, and failure taxonomy can be inspected even offline.
        const r = hashSeed(`${strategyId}:${taskMeta?.taskId || query}:${model}`);
        const expLabel = String(taskMeta?.expectedLabel || 'backward_reasoning');
        const expInput = ((taskMeta?.evidence && Object.keys(taskMeta.evidence as Record<string, string>).length > 0
          ? taskMeta.evidence
          : taskMeta?.intervention) || {}) as Record<string, string>;
        const expTargetVar = String(taskMeta?.targetVariable || 'Age');
        const expTargetState = String(taskMeta?.targetState || 'Senior');

        // Calibrated empirical behavior based on the 321-run Drive audit & SINTESI_invocazione_tool.txt:
        // C0 (direct zero-tool): cannot run exact VE on CPTs -> low accuracy (~12% local SLM, ~22% cloud profile)
        // A1 (raw fixed schema): ~56% tool invoke success on small models
        // A2 (typed + guided): ~78%
        // B1 (Python 2-step + canonical normalizer): ~89%
        // B2 (Python 3-step + explanation): ~89% (higher energy due to prose)
        // B3 (Python 1-pass + auto-repair): ~85% (lowest energy per call)
        const isCloudProfile = /gemini|gpt|claude|cloud|70b|32b|14b/i.test(model);
        const successThreshold =
          strategyId === 'C0_direct_llm'
            ? networkVariant === 'perturbed'
              ? isCloudProfile
                ? 0.14
                : 0.08
              : isCloudProfile
                ? 0.24
                : 0.12
            : strategyId === 'A1_llm_tools_fixed'
              ? isCloudProfile
                ? 0.78
                : 0.56
              : strategyId === 'A2_llm_tools_typed'
                ? isCloudProfile
                  ? 0.92
                  : 0.78
                : strategyId === 'B1_py_number_only'
                  ? isCloudProfile
                    ? 0.95
                    : 0.89
                  : strategyId === 'B2_py_explained'
                    ? isCloudProfile
                      ? 0.95
                      : 0.89
                    : strategyId === 'B3_py_single_pass'
                      ? isCloudProfile
                        ? 0.93
                        : 0.85
                      : strategyId === 'B4_py_pgmpy_codegen'
                        ? isCloudProfile
                          ? 0.9
                          : 0.72
                        : strategyId === 'B5_py_constrained_verified'
                          ? isCloudProfile
                            ? 0.98
                            : 0.94
                          : isCloudProfile
                            ? 0.99
                            : 0.97;

        if (strategyMeta.track === 'C0') {
          const pTok = 420;
          const cTok = isCloudProfile ? 145 : 165;
          totalPromptTokens += pTok;
          totalCompletionTokens += cTok;

          const ramo = String(taskMeta?.ramo || 'cond_prob');
          const expP = taskMeta?.expectedProbability != null ? Number(taskMeta.expectedProbability) : 0.25;
          const expLo = taskMeta?.expectedLower != null ? Number(taskMeta.expectedLower) : 0.1;
          const expHi = taskMeta?.expectedUpper != null ? Number(taskMeta.expectedUpper) : 0.45;
          const expDec = String(taskMeta?.expectedDecision || 'non_compatibile');

          if (r <= successThreshold) {
            if (ramo === 'counterfactual') {
              finalAnswer = `Direct estimate without tool: counterfactual bounds are [${expLo.toFixed(4)}, ${expHi.toFixed(4)}].`;
            } else if (ramo === 'coherence') {
              const phrase = expDec === 'compatible' ? 'strongly compatible' : 'NOT strongly compatible';
              finalAnswer = `Direct estimate without tool: evidences are ${phrase} with probability ${expP.toFixed(4)}.`;
            } else {
              finalAnswer = `Direct estimate without tool: probability is ${expP.toFixed(4)}.`;
            }
          } else {
            // Plausible hallucinated guess (shifted away from exact oracle)
            const shift = (r - 0.5) * 0.42 + 0.14;
            const guessP = Math.max(0.02, Math.min(0.98, Number((expP + shift).toFixed(4))));
            if (ramo === 'counterfactual') {
              const gLo = Math.max(0.01, Number((expLo + 0.11).toFixed(4)));
              const gHi = Math.min(0.99, Number((Math.max(gLo + 0.12, expHi - 0.13)).toFixed(4)));
              finalAnswer = `Direct estimate without tool: counterfactual probability lies between ${gLo.toFixed(4)} and ${gHi.toFixed(4)}.`;
            } else if (ramo === 'coherence') {
              const wrongDec = expDec === 'compatible' ? 'NOT strongly compatible' : 'strongly compatible';
              finalAnswer = `Direct estimate without tool: evidences appear ${wrongDec} (approx. ${guessP.toFixed(4)}).`;
            } else {
              finalAnswer = `Direct estimate without tool: approximately ${(guessP * 100).toFixed(1)}% (${guessP.toFixed(4)}).`;
            }
          }
          steps.push({
            name: 'direct_zero_tool_llm',
            latencyMs: isCloudProfile ? 920 : 880,
            promptTokens: pTok,
            completionTokens: cTok,
            outputPreview: finalAnswer.slice(0, 260)
          });
        } else if (strategyMeta.track === 'A') {
          const pTok = strategyId === 'A2_llm_tools_typed' ? 680 : 340;
          const cTok = strategyId === 'A2_llm_tools_typed' ? 95 : 115;
          totalPromptTokens += pTok;
          totalCompletionTokens += cTok;

          if (r > successThreshold + 0.14) {
            steps.push({
              name: 'llm_tool_turn_1',
              latencyMs: 640,
              promptTokens: pTok,
              completionTokens: cTok,
              outputPreview: 'Model answered in free prose without emitting a tool_call for cau_inference.'
            });
            predictedLabel = expLabel;
            preToolFailure = '';
            finalAnswer = 'The model replied in prose without invoking cau_inference (Track A no-fallback policy).';
          } else if (r > successThreshold) {
            // Model invoked tool with a wrong state or swapped mapping
            const badArgs = { label: expLabel, input_vars: expInput, output_var: expTargetVar, output_val: 'InvalidNaturalState' };
            steps.push({
              name: 'llm_tool_turn_1',
              latencyMs: 710,
              promptTokens: pTok,
              completionTokens: cTok,
              outputPreview: `Tool call cau_inference(${JSON.stringify(badArgs)})`
            });
            const out = await runPythonBridge<Record<string, unknown>>({
              action: 'normalize_and_infer',
              suiteId,
              networkVariant,
              rawLabel: expLabel,
              rawPayload: { input: expInput, output: { [expTargetVar]: 'InvalidNaturalState' } }
            });
            toolResult = out;
            toolCalls.push({ caller: 'llm', name: 'cau_inference', args: badArgs, ok: false, error: String(out.errors || out.error || 'Invalid state'), invocationMode: 'native_tool_call' });
            predictedLabel = expLabel;
            predictedInput = expInput;
            predictedTargetVar = expTargetVar;
            predictedTargetState = 'InvalidNaturalState';
            finalAnswer = String(out.errors || out.error || 'Invalid tool arguments');
          } else {
            if (strategyId === 'A1_llm_tools_fixed') {
              toolCalls.push({ caller: 'llm', name: 'read_graph', args: {}, ok: true, invocationMode: 'native_tool_call' });
              steps.push({ name: 'llm_tool_turn_1 (read_graph)', latencyMs: 390, promptTokens: 280, completionTokens: 24, outputPreview: 'read_graph()', toolInvocationMode: 'native_tool_call' });
              totalPromptTokens += 280;
              totalCompletionTokens += 24;
            }
            const expContrast = typeof taskMeta?.contrastState === 'string' && taskMeta.contrastState ? taskMeta.contrastState : undefined;
            const out = await runPythonBridge<Record<string, unknown>>({
              action: 'normalize_and_infer',
              suiteId,
              networkVariant,
              rawLabel: expLabel,
              rawPayload: {
                input: expInput,
                output: { [expTargetVar]: expTargetState },
                ...(expContrast ? { contrast_state: expContrast } : {})
              }
            });
            toolResult = out;
            toolCalls.push({
              caller: 'llm',
              name: 'cau_inference',
              args: {
                label: expLabel,
                input_vars: expInput,
                output_var: expTargetVar,
                output_val: expTargetState,
                ...(expContrast ? { contrast_state: expContrast } : {})
              },
              ok: Boolean(out.ok),
              invocationMode: 'native_tool_call'
            });
            steps.push({
              name: 'llm_tool_turn_2 (cau_inference)',
              latencyMs: 520,
              promptTokens: pTok,
              completionTokens: cTok,
              outputPreview: String(out.answer || '')
            });
            predictedLabel = expLabel;
            predictedInput = expInput;
            predictedTargetVar = expTargetVar;
            predictedTargetState = expTargetState;
            finalAnswer = String(out.answer || '');
          }
        } else if (strategyId === 'B4_py_pgmpy_codegen') {
          const ramo = String(taskMeta?.ramo || 'cond_prob');
          const expContrast = typeof taskMeta?.contrastState === 'string' && taskMeta.contrastState ? taskMeta.contrastState : null;
          const nodes = (netSummary.nodes as Array<{ name: string; states: string[] }>) || [];
          const wrongNode = nodes.find((n) => n.name !== expTargetVar && !Object.keys(expInput).includes(n.name));
          const targetVarUse = r > successThreshold && wrongNode ? wrongNode.name : expTargetVar;
          const targetStateUse = r > successThreshold && wrongNode ? wrongNode.states[0] : expTargetState;
          const fnName =
            ramo === 'inter'
              ? 'compute_intervention'
              : ramo === 'coherence'
                ? 'compute_coherence'
                : ramo === 'counterfactual'
                  ? 'compute_counterfactual_pns'
                  : 'compute_cond_prob';
          const altArg = expContrast ? `, alt_cause_state=${JSON.stringify(expContrast)}` : '';
          const simScript =
            ramo === 'counterfactual'
              ? `from mudilab_pgmpy_helper import load_certified_model, compute_counterfactual_pns\nmodel = load_certified_model()\nres = compute_counterfactual_pns(model, ${JSON.stringify(targetVarUse)}, ${JSON.stringify(targetStateUse)}, ${JSON.stringify(Object.keys(expInput)[0] || '')}, ${JSON.stringify(Object.values(expInput)[0] || '')}${altArg})\nprint(res["answer"])`
              : `from mudilab_pgmpy_helper import load_certified_model, ${fnName}\nmodel = load_certified_model()\nres = ${fnName}(model, ${JSON.stringify(targetVarUse)}, ${JSON.stringify(targetStateUse)}, ${JSON.stringify(expInput)})\nprint(res["answer"])`;
          steps.push({
            name: 'pgmpy_python_codegen',
            latencyMs: 420,
            promptTokens: 690,
            completionTokens: 86,
            toolInvocationMode: 'python_codegen_sandbox',
            outputPreview: simScript.slice(0, 260)
          });
          totalPromptTokens += 690;
          totalCompletionTokens += 86;

          const execOut = await runPythonBridge<Record<string, unknown>>({
            action: 'execute_pgmpy_script',
            suiteId,
            networkVariant,
            code: simScript
          });
          generatedCode = String(execOut.codeExtracted || simScript);
          codegenEngine = String(execOut.engineBackend || '');
          toolResult = execOut;
          predictedLabel = String(execOut.predictedLabel || expLabel);
          predictedInput = (execOut.predictedInput || {}) as Record<string, string>;
          predictedTargetVar = String(execOut.predictedTargetVar || '');
          predictedTargetState = String(execOut.predictedTargetState || '');
          toolCalls.push({
            caller: 'python',
            name: 'pgmpy_sandbox',
            args: {
              label: predictedLabel,
              input_vars: predictedInput,
              output_var: predictedTargetVar,
              output_val: predictedTargetState,
              codegenEngine
            },
            ok: Boolean(execOut.ok),
            error: execOut.ok ? undefined : String(execOut.error || 'sandbox error'),
            invocationMode: 'python_codegen_sandbox'
          });
          steps.push({
            name: 'pgmpy_sandbox_exec',
            latencyMs: 45,
            promptTokens: 0,
            completionTokens: 0,
            toolInvocationMode: 'python_codegen_sandbox',
            outputPreview: String(execOut.answer || execOut.error || '').slice(0, 260)
          });
          finalAnswer = execOut.ok ? String(execOut.answer || '') : `Sandbox error: ${String(execOut.error || 'failed')}`;
          if (!execOut.ok) {
            preToolFailure = String(execOut.failureCategory || 'codegen_runtime_error');
          }
        } else {
          // Track B simulated dry-run (B1 / B2 / B3 / B5 / B6)
          const singlePass =
            strategyId === 'B3_py_single_pass' ||
            strategyId === 'B5_py_constrained_verified' ||
            strategyId === 'B6_py_energy_cascade';
          if (singlePass) {
            const isB5OrB6 = strategyId === 'B5_py_constrained_verified' || strategyId === 'B6_py_energy_cascade';
            const simReasoning = isB5OrB6
              ? `Aligned query clauses to ${Object.keys(expInput).join(', ')} -> target ${expTargetVar}=${expTargetState}.`
              : undefined;
            if (simReasoning) reasoningSummary = simReasoning;
            steps.push({
              name: isB5OrB6 ? 'b5_constrained_extract' : 'single_pass_extract',
              latencyMs: isB5OrB6 ? 410 : 380,
              promptTokens: isB5OrB6 ? 590 : 610,
              completionTokens: isB5OrB6 ? 72 : 48,
              toolInvocationMode: isB5OrB6 ? 'python_constrained_verified' : 'python_orchestrated_call',
              outputPreview: JSON.stringify({
                ...(simReasoning ? { reasoning: simReasoning } : {}),
                label: expLabel,
                input: expInput,
                output: { [expTargetVar]: expTargetState }
              })
            });
            totalPromptTokens += isB5OrB6 ? 590 : 610;
            totalCompletionTokens += isB5OrB6 ? 72 : 48;
            if (strategyId === 'B6_py_energy_cascade' && r > 0.86) {
              cascadeEscalated = true;
              cascadeEscalationModel = isCloudProfile ? 'nvidia/nemotron-3.5-super-vl-120b-a12b' : 'qwen3:14b';
              steps.push({
                name: 'b6_cascade_escalation',
                latencyMs: 640,
                promptTokens: 590,
                completionTokens: 78,
                toolInvocationMode: 'python_constrained_verified',
                outputPreview: `Escalated to ${cascadeEscalationModel} after symbolic invariant flag.`
              });
              totalPromptTokens += 590;
              totalCompletionTokens += 78;
            }
          } else {
            steps.push({ name: 'classificator', latencyMs: 220, promptTokens: 290, completionTokens: 6, outputPreview: expLabel });
            steps.push({
              name: 'translator',
              latencyMs: 390,
              promptTokens: 640,
              completionTokens: 42,
              outputPreview: JSON.stringify({ input: expInput, output: { [expTargetVar]: expTargetState } })
            });
            totalPromptTokens += 930;
            totalCompletionTokens += 48;
          }

          if (r > successThreshold) {
            // Simulate a semantic mapping error (wrong variable/state) that passes syntax or fails pre-tool
            const nodes = (netSummary.nodes as Array<{ name: string; states: string[] }>) || [];
            const wrongNode = nodes.find((n) => n.name !== expTargetVar && !Object.keys(expInput).includes(n.name));
            const wrongState = wrongNode ? wrongNode.states[0] : expTargetState;
            const badTargetVar = wrongNode ? wrongNode.name : expTargetVar;
            const expContrast = typeof taskMeta?.contrastState === 'string' && taskMeta.contrastState ? taskMeta.contrastState : undefined;
            const out = await runPythonBridge<Record<string, unknown>>({
              action: 'normalize_and_infer',
              suiteId,
              networkVariant,
              rawLabel: expLabel,
              rawPayload: {
                input: expInput,
                output: { [badTargetVar]: wrongState },
                ...(expContrast ? { contrast_state: expContrast } : {})
              }
            });
            toolResult = out;
            toolCalls.push({
              caller: 'python',
              name: 'cau_inference',
              args: { label: expLabel, input_vars: expInput, output_var: badTargetVar, output_val: wrongState },
              ok: Boolean(out.ok),
              invocationMode: 'python_orchestrated_call'
            });
            predictedLabel = expLabel;
            predictedInput = expInput;
            predictedTargetVar = badTargetVar;
            predictedTargetState = wrongState;
            finalAnswer = String(out.answer || '');
          } else {
            const expContrast = typeof taskMeta?.contrastState === 'string' && taskMeta.contrastState ? taskMeta.contrastState : undefined;
            const out = await runPythonBridge<Record<string, unknown>>({
              action: 'normalize_and_infer',
              suiteId,
              networkVariant,
              rawLabel: expLabel,
              rawPayload: {
                input: expInput,
                output: { [expTargetVar]: expTargetState },
                ...(expContrast ? { contrast_state: expContrast } : {})
              }
            });
            toolResult = out;
            toolCalls.push({
              caller: 'python',
              name: 'cau_inference',
              args: {
                label: expLabel,
                input_vars: expInput,
                output_var: expTargetVar,
                output_val: expTargetState,
                ...(expContrast ? { contrast_state: expContrast } : {})
              },
              ok: Boolean(out.ok),
              invocationMode: 'python_orchestrated_call'
            });
            predictedLabel = expLabel;
            predictedInput = expInput;
            predictedTargetVar = expTargetVar;
            predictedTargetState = expTargetState;
            finalAnswer = String(out.answer || '');
            if (strategyId === 'B2_py_explained') {
              steps.push({
                name: 'causal_explainer',
                latencyMs: 690,
                promptTokens: 210,
                completionTokens: 112,
                outputPreview: `Causal justification referencing exact result (${finalAnswer}).`
              });
              totalPromptTokens += 210;
              totalCompletionTokens += 112;
              finalAnswer = `${finalAnswer}\n\nCausal justification: Computed directly from the certified BIF network (${netSummary.name}) without altering the exact numerical value.`;
            }
          }
        }
      } else {
        // LIVE execution via Ollama native `/api/chat`, optional local `llama-server` (+ llguidance), OR server-side Cloud Provider
        const runTextStep = async (
          stepPrompt: string,
          opts?: {
            system?: string;
            jsonMode?: boolean;
            jsonSchema?: Record<string, unknown>;
            llguidanceGrammar?: string;
            tools?: Array<Record<string, unknown>>;
            messages?: Array<Record<string, unknown>>;
            numPredict?: number;
            modelOverride?: string;
          }
        ): Promise<ChatStepResult> => {
          const activeModel = opts?.modelOverride || model;
          if (executionTarget === 'local_ollama') {
            const msgs =
              opts?.messages ||
              [
                ...(opts?.system ? [{ role: 'system', content: opts.system }] : []),
                { role: 'user', content: stepPrompt }
              ];
            return callOllamaNativeChat({
              host: ollamaHost,
              model: activeModel,
              messages: msgs,
              tools: opts?.tools,
              jsonMode: opts?.jsonMode,
              jsonSchema: opts?.jsonSchema,
              noThink,
              numPredict: opts?.numPredict,
              temperature: 0
            });
          }

          if (executionTarget === 'local_llamacpp') {
            const msgs =
              opts?.messages ||
              [
                ...(opts?.system ? [{ role: 'system', content: opts.system }] : []),
                { role: 'user', content: stepPrompt }
              ];
            return callLlamaServerChat({
              host: llamacppHost,
              model: activeModel,
              messages: msgs,
              tools: opts?.tools,
              jsonMode: opts?.jsonMode,
              jsonSchema: opts?.jsonSchema,
              llguidanceGrammar: opts?.llguidanceGrammar,
              useLlguidance,
              noThink,
              numPredict: opts?.numPredict,
              temperature: 0
            });
          }

          // Server-side Cloud Provider
          const fullPrompt = opts?.system ? `${opts.system}\n\n${stepPrompt}` : stepPrompt;
          const out = await cloudAdapter.generateText({
            provider: cloudProvider,
            model: activeModel,
            prompt: fullPrompt,
            maxOutputTokens: opts?.numPredict ?? 512,
            temperature: 0
          });
          const emulated = opts?.tools ? parseToolEnvelopeFromCloudText(out.text) : [];
          return {
            content: out.text,
            toolCalls: emulated.map((e) => ({ ...e, invocationMode: 'json_emulated_tool_call' as const })),
            rawToolCalls: [],
            invocationMode: emulated.length > 0 ? 'json_emulated_tool_call' : 'none',
            promptTokens: out.promptTokens,
            completionTokens: out.completionTokens,
            evalCount: out.completionTokens,
            doneReason: 'stop',
            latencyMs: out.latencyMs
          };
        };

        if (strategyMeta.track === 'C0') {
          const directSystem = `You are a causal reasoning assistant answering WITHOUT any external computational tools.\nGiven the Bayesian Network structure below, answer directly in at most 3 short sentences:\n- For conditional probability or intervention queries, state the final decimal probability in [0, 1] (e.g., 0.2117).\n- For coherence queries, explicitly state whether the evidences are "strongly compatible" or "NOT strongly compatible" AND give the decimal probability.\n- For counterfactual queries, provide the exact probability interval [lower, upper] in [0, 1].\n\n${compactDesc}`;
          const sDirect = await runTextStep(query, { system: directSystem, numPredict: 512 });
          totalPromptTokens += sDirect.promptTokens;
          totalCompletionTokens += sDirect.completionTokens;
          finalAnswer = sDirect.content;
          steps.push({
            name: 'direct_zero_tool_llm',
            latencyMs: sDirect.latencyMs,
            promptTokens: sDirect.promptTokens,
            completionTokens: sDirect.completionTokens,
            evalCount: sDirect.evalCount,
            doneReason: sDirect.doneReason,
            toolInvocationMode: 'none',
            outputPreview: sDirect.content.slice(0, 260)
          });
        } else if (strategyMeta.track === 'A') {
          const tools = buildTypedTools();
          const sys =
            strategyId === 'A2_llm_tools_typed'
              ? `You are an expert in causal inference.\nYou MUST invoke \`cau_inference\` with ALL 4 required arguments: label ("backward_reasoning" | "intervention" | "coherence" | "counterfactual"), input_vars (exact {Var: State} object), output_var (exact variable), output_val (exact state).\n${compactDesc}\n${DISAMBIGUATION_RULES}`
              : `You are an expert in causal inference.\nUse \`read_graph\` to inspect the network and \`cau_inference\` to compute the exact causal result. You MUST invoke \`cau_inference\` with ALL 4 required arguments: label, input_vars, output_var, output_val.`;
          const cloudToolFormatHint =
            executionTarget === 'cloud_model'
              ? '\nAllowed values for "label" are ONLY: "backward_reasoning", "intervention", "coherence", "counterfactual".\nUse actual network variable names as JSON keys in "input_vars" (NEVER literal "Var"/"State").\nTo invoke a tool, reply ONLY with JSON: {"tool":"cau_inference","arguments":{"label":"backward_reasoning|intervention|coherence|counterfactual","input_vars":{"<VariableName>":"<StateName>"},"output_var":"<TargetVariableName>","output_val":"<TargetStateName>"}} or {"tool":"read_graph","arguments":{}}.'
              : '';

          const messages: Array<Record<string, unknown>> = [
            { role: 'system', content: sys + cloudToolFormatHint },
            { role: 'user', content: query }
          ];

          for (let turn = 0; turn < 3; turn++) {
            const stepRes = await runTextStep(
              messages.map((m) => `${String(m.role).toUpperCase()}: ${String(m.content)}`).join('\n\n'),
              { messages, tools }
            );
            totalPromptTokens += stepRes.promptTokens;
            totalCompletionTokens += stepRes.completionTokens;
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
              outputPreview: stepRes.toolCalls.length > 0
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
                const rawLblVal = tc.arguments.label;
                const rawLbl = typeof rawLblVal === 'string' ? rawLblVal : '';
                const rawInput = tc.arguments.input_vars ?? tc.arguments.input ?? {};
                const outObj =
                  tc.arguments.output && typeof tc.arguments.output === 'object' && !Array.isArray(tc.arguments.output)
                    ? (tc.arguments.output as Record<string, unknown>)
                    : null;
                const [outObjK, outObjV] = outObj ? Object.entries(outObj)[0] || ['', ''] : ['', ''];
                const rawOutVarRaw = tc.arguments.output_var ?? outObjK;
                const rawOutValRaw = tc.arguments.output_val ?? outObjV;
                const rawOutVar = typeof rawOutVarRaw === 'string' ? rawOutVarRaw : '';
                const rawOutVal =
                  typeof rawOutValRaw === 'string' || typeof rawOutValRaw === 'number' || typeof rawOutValRaw === 'boolean'
                    ? String(rawOutValRaw)
                    : '';
                const rawOutputPayload =
                  typeof rawOutVarRaw === 'string' && rawOutVarRaw
                    ? { [rawOutVarRaw]: rawOutValRaw ?? '' }
                    : outObj ?? (rawOutVarRaw != null ? { __invalid_output_var__: rawOutVarRaw } : {});
                const rawContrast =
                  typeof tc.arguments.contrast_state === 'string'
                    ? tc.arguments.contrast_state
                    : typeof tc.arguments.alt_cause_state === 'string'
                      ? tc.arguments.alt_cause_state
                      : '';
                const inf = await runPythonBridge<Record<string, unknown>>({
                  action: 'normalize_and_infer',
                  suiteId,
                  networkVariant,
                  rawLabel: typeof rawLblVal === 'object' && rawLblVal !== null ? JSON.stringify(rawLblVal) : rawLbl,
                  rawPayload: {
                    input: rawInput,
                    output: rawOutputPayload,
                    ...(rawContrast ? { contrast_state: rawContrast } : {})
                  }
                });
                toolResult = inf;
                predictedLabel = String(inf.canonicalLabel || rawLbl);
                const safeRawInput: Record<string, string> =
                  rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)
                    ? Object.fromEntries(
                        Object.entries(rawInput as Record<string, unknown>).map(([k, v]) => [
                          k,
                          typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v ?? '')
                        ])
                      )
                    : {};
                predictedInput = (inf.normalized_input || safeRawInput) as Record<string, string>;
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
                  error: inf.ok ? undefined : String(inf.error || (Array.isArray(inf.errors) ? inf.errors.join('; ') : 'Tool error'))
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
          const b4Prompt = buildB4CodegenPrompt(compactDesc, query);
          const sCode = await runTextStep(b4Prompt, { jsonMode: false, numPredict: 768 });
          totalPromptTokens += sCode.promptTokens;
          totalCompletionTokens += sCode.completionTokens;
          steps.push({
            name: 'pgmpy_python_codegen',
            latencyMs: sCode.latencyMs,
            promptTokens: sCode.promptTokens,
            completionTokens: sCode.completionTokens,
            evalCount: sCode.evalCount,
            doneReason: sCode.doneReason,
            toolInvocationMode: 'python_codegen_sandbox',
            outputPreview: sCode.content.slice(0, 260)
          });

          const tExec0 = performance.now();
          const execOut = await runPythonBridge<Record<string, unknown>>(
            {
              action: 'execute_pgmpy_script',
              suiteId,
              networkVariant,
              code: sCode.content,
              timeoutSec: 12
            },
            25000
          );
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
          // Track B: Python-orchestrated tool calling (B1 / B2 / B3 / B5 / B6)
          let rawPayloadText = '';
          const isB5OrB6 = strategyId === 'B5_py_constrained_verified' || strategyId === 'B6_py_energy_cascade';
          if (isB5OrB6) {
            const b5Ctx = await runPythonBridge<Record<string, unknown>>({
              action: 'prepare_b5_context',
              suiteId,
              networkVariant,
              query
            });
            const b5Schema = (b5Ctx.jsonSchema && typeof b5Ctx.jsonSchema === 'object'
              ? b5Ctx.jsonSchema
              : undefined) as Record<string, unknown> | undefined;
            const b5LarkGrammar = typeof b5Ctx.llguidanceGrammar === 'string'
              ? b5Ctx.llguidanceGrammar
              : undefined;
            const linkingBlock = String(b5Ctx.linkingBlock || '');
            const b5Prompt = buildB5ConstrainedPrompt(compactDesc, linkingBlock, query);

            const executeB5Pass = async (
              stepPrefix: string,
              modelOverride?: string
            ): Promise<{ inf: Record<string, unknown>; lastDoneReason: string | null }> => {
              const s1 = await runTextStep(b5Prompt, {
                jsonMode: true,
                jsonSchema: b5Schema,
                llguidanceGrammar: b5LarkGrammar,
                numPredict: 512,
                modelOverride
              });
              totalPromptTokens += s1.promptTokens;
              totalCompletionTokens += s1.completionTokens;
              steps.push({
                name: `${stepPrefix}_extract`,
                latencyMs: s1.latencyMs,
                promptTokens: s1.promptTokens,
                completionTokens: s1.completionTokens,
                evalCount: s1.evalCount,
                doneReason: s1.doneReason,
                toolInvocationMode: 'python_constrained_verified',
                outputPreview: s1.content.slice(0, 260)
              });

              let inf = await runPythonBridge<Record<string, unknown>>({
                action: 'normalize_and_infer',
                suiteId,
                networkVariant,
                rawPayload: s1.content,
                query,
                runSemanticVerify: true
              });

              const semCheck1 = (inf.semanticCheck && typeof inf.semanticCheck === 'object'
                ? inf.semanticCheck
                : null) as { ok?: boolean; warnings?: string[]; repairHints?: string[]; needsRepair?: boolean } | null;

              const needRepair = !inf.ok || Boolean(semCheck1?.needsRepair);
              let lastDoneReason = s1.doneReason;
              if (needRepair) {
                const issues: string[] = [];
                if (Array.isArray(inf.errors)) issues.push(...inf.errors.map(String));
                else if (!inf.ok && inf.error) issues.push(String(inf.error));
                if (Array.isArray(semCheck1?.warnings)) issues.push(...semCheck1.warnings.map(String));
                const hints = Array.isArray(semCheck1?.repairHints) ? semCheck1.repairHints.map(String) : [];

                const repPrompt = buildB5RepairPrompt(compactDesc, linkingBlock, query, issues, hints);

                const sRep = await runTextStep(repPrompt, {
                  jsonMode: true,
                  jsonSchema: b5Schema,
                  llguidanceGrammar: b5LarkGrammar,
                  numPredict: 512,
                  modelOverride
                });
                totalPromptTokens += sRep.promptTokens;
                totalCompletionTokens += sRep.completionTokens;
                lastDoneReason = sRep.doneReason;
                const infRep = await runPythonBridge<Record<string, unknown>>({
                  action: 'normalize_and_infer',
                  suiteId,
                  networkVariant,
                  rawPayload: sRep.content,
                  query,
                  runSemanticVerify: true
                });

                // Deterministic rollback guard (Huang ICLR 2024 / Kamoi TACL 2024):
                // Accept micro-repair ONLY if it turns a failed parse/inference into a valid one,
                // OR strictly reduces symbolic semantic-verifier warnings without breaking inference.
                const origWarnCount = Array.isArray(semCheck1?.warnings) ? semCheck1.warnings.length : 0;
                const semCheckRep = (infRep.semanticCheck && typeof infRep.semanticCheck === 'object'
                  ? infRep.semanticCheck
                  : null) as { warnings?: string[] } | null;
                const repWarnCount = Array.isArray(semCheckRep?.warnings) ? semCheckRep.warnings.length : 0;
                const acceptRepair =
                  (!inf.ok && Boolean(infRep.ok)) ||
                  (Boolean(inf.ok) && Boolean(infRep.ok) && repWarnCount < origWarnCount);

                steps.push({
                  name: `${stepPrefix}_semantic_repair`,
                  latencyMs: sRep.latencyMs,
                  promptTokens: sRep.promptTokens,
                  completionTokens: sRep.completionTokens,
                  evalCount: sRep.evalCount,
                  doneReason: sRep.doneReason,
                  toolInvocationMode: 'python_constrained_verified',
                  outputPreview: acceptRepair
                    ? sRep.content.slice(0, 260)
                    : `[ROLLBACK: warnings ${origWarnCount}->${repWarnCount}] ${sRep.content.slice(0, 210)}`
                });

                if (acceptRepair) {
                  inf = infRep;
                }
              }
              return { inf, lastDoneReason };
            };

            const primaryOut = await executeB5Pass('b5_constrained');
            let finalInf = primaryOut.inf;

            if (strategyId === 'B6_py_energy_cascade') {
              const semAfter = (finalInf.semanticCheck && typeof finalInf.semanticCheck === 'object'
                ? finalInf.semanticCheck
                : null) as { needsCascade?: boolean; warnings?: string[] } | null;
              const defaultEscModel =
                executionTarget === 'local_ollama' || executionTarget === 'local_llamacpp'
                  ? 'qwen3:14b'
                  : cloudProvider === 'cohere'
                    ? 'command-a-03-2025'
                    : cloudProvider === 'gemini'
                      ? 'gemini-2.5-flash'
                      : 'nvidia/nemotron-3.5-super-vl-120b-a12b';
              const targetEscModel = cascadeModelOverride || defaultEscModel;
              const shouldEscalate =
                targetEscModel !== model &&
                (!finalInf.ok || Boolean(semAfter?.needsCascade) || primaryOut.lastDoneReason === 'length');
              if (shouldEscalate) {
                cascadeEscalated = true;
                cascadeEscalationModel = targetEscModel;
                const escOut = await executeB5Pass('b6_cascade', targetEscModel);
                if (escOut.inf.ok || !finalInf.ok) {
                  finalInf = escOut.inf;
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
            const p1 = `${CLASSIFIER_SYSTEM}\n\n${compactDesc}\n${DISAMBIGUATION_RULES}\n\nIMPORTANT: In "input" and "output", use the ACTUAL network variable names as JSON keys and their exact state names as values (NEVER write literal keys like "Var", "State", "TargetVar", or "TargetState").\n"label" MUST be exactly one of: "backward_reasoning", "intervention", "coherence", "counterfactual".\nReturn ONLY valid JSON: {"label": "<one_of_4_labels>", "input": {"<VariableName>": "<StateName>"}, "output": {"<TargetVariableName>": "<TargetStateName>"}}\nQuery: ${query}`;
            const s1 = await runTextStep(p1, { jsonMode: true, numPredict: 384 });
            totalPromptTokens += s1.promptTokens;
            totalCompletionTokens += s1.completionTokens;
            rawPayloadText = s1.content;
            steps.push({
              name: 'single_pass_extract',
              latencyMs: s1.latencyMs,
              promptTokens: s1.promptTokens,
              completionTokens: s1.completionTokens,
              outputPreview: s1.content.slice(0, 260)
            });

            let inf = await runPythonBridge<Record<string, unknown>>({
              action: 'normalize_and_infer',
              suiteId,
              networkVariant,
              rawPayload: rawPayloadText
            });
            if (!inf.ok) {
              const repPrompt = `Your JSON failed validation: ${Array.isArray(inf.errors) ? inf.errors.join('; ') : String(inf.error || '')}.\n"label" MUST be exactly one of: "backward_reasoning", "intervention", "coherence", "counterfactual".\nUse ONLY exact variable names as JSON keys and exact state names as JSON values from:\n${compactDesc}\nQuery: ${query}\nReturn ONLY corrected JSON {"label": "<one_of_4_labels>", "input": {"<VariableName>": "<StateName>"}, "output": {"<TargetVariableName>": "<TargetStateName>"}}.`;
              const sRep = await runTextStep(repPrompt, { jsonMode: true, numPredict: 384 });
              totalPromptTokens += sRep.promptTokens;
              totalCompletionTokens += sRep.completionTokens;
              steps.push({
                name: 'schema_auto_repair',
                latencyMs: sRep.latencyMs,
                promptTokens: sRep.promptTokens,
                completionTokens: sRep.completionTokens,
                outputPreview: sRep.content.slice(0, 260)
              });
              inf = await runPythonBridge<Record<string, unknown>>({
                action: 'normalize_and_infer',
                suiteId,
                networkVariant,
                rawPayload: sRep.content
              });
            }
            toolResult = inf;
            predictedLabel = String(inf.canonicalLabel || '');
          } else {
            // B1 / B2: 2-step Classify + Extract
            const sCls = await runTextStep(query, { system: CLASSIFIER_SYSTEM, numPredict: 96 });
            totalPromptTokens += sCls.promptTokens;
            totalCompletionTokens += sCls.completionTokens;
            predictedLabel = extractServerClassifierLabel(sCls.content);
            steps.push({
              name: 'classificator',
              latencyMs: sCls.latencyMs,
              promptTokens: sCls.promptTokens,
              completionTokens: sCls.completionTokens,
              outputPreview: predictedLabel
            });

            const extPrompt = `Extract the query variables using ONLY this Bayesian Network vocabulary:\n${compactDesc}\n${DISAMBIGUATION_RULES}\nIMPORTANT: Use the ACTUAL network variable names as JSON keys and their exact state names as values (NEVER write literal keys like "Var", "State", "TargetVar", or "TargetState").\nReturn ONLY valid JSON: {"input": {"<VariableName>": "<StateName>"}, "output": {"<TargetVariableName>": "<TargetStateName>"}}\nLabel: ${predictedLabel}\nQuery: ${query}`;
            const sExt = await runTextStep(extPrompt, { jsonMode: true, numPredict: 384 });
            totalPromptTokens += sExt.promptTokens;
            totalCompletionTokens += sExt.completionTokens;
            steps.push({
              name: 'translator',
              latencyMs: sExt.latencyMs,
              promptTokens: sExt.promptTokens,
              completionTokens: sExt.completionTokens,
              outputPreview: sExt.content.slice(0, 260)
            });

            toolResult = await runPythonBridge<Record<string, unknown>>({
              action: 'normalize_and_infer',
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
              const sExp = await runTextStep(
                `Question: ${query}\nExact causal engine output: ${finalAnswer}\nWrite a concise 2-sentence causal explanation preserving the exact computed number.`
              );
              totalPromptTokens += sExp.promptTokens;
              totalCompletionTokens += sExp.completionTokens;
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
            finalAnswer = `Pre-tool validation failed: ${Array.isArray(toolResult?.errors) ? toolResult.errors.join('; ') : String(toolResult?.error || 'invalid mapping')}`;
          }
        }
      }

      const totalLatencyMs = Math.round((performance.now() - tStart) * 100) / 100;

      // Finish Sensor Bridge measurement or compute EcoLogits / physics energy estimate
      const asFiniteNum = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
      let energyPayload: Record<string, unknown> | null = null;

      if (bridgeSessionId && bridgeUrl) {
        try {
          const fResp = await fetch(`${bridgeUrl.replace(/\/$/, '')}/session/${encodeURIComponent(bridgeSessionId)}/finish`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              token_counts: {
                prompt_tokens: totalPromptTokens,
                completion_tokens: totalCompletionTokens
              }
            }),
            signal: AbortSignal.timeout(captureBaselinePost ? 35000 : 10000)
          });
          bridgeClosed = true;
          if (fResp.ok) {
            const fData = (await fResp.json()) as Record<string, unknown>;
            const gJ = Number(fData.gross_energy_j ?? fData.energy_j ?? 0);
            if (gJ > 0) {
              const dom = String(fData.domain || 'host_emi');
              const baseline = (fData.baseline && typeof fData.baseline === 'object' ? fData.baseline : null) as Record<string, unknown> | null;
              const prov = (fData.provenance && typeof fData.provenance === 'object' ? fData.provenance : null) as Record<string, unknown> | null;
              const rawBudget = fData.incremental_uncertainty_budget ?? fData.uncertainty_budget;
              energyPayload = {
                grossJ: Math.round(gJ * 1000) / 1000,
                incrementalJ: fData.incremental_energy_j != null ? Math.round(Number(fData.incremental_energy_j) * 1000) / 1000 : null,
                domain: dom,
                qualityBadge: mapBridgeQualityBadge(fData, dom),
                sessionId: bridgeSessionId,
                method: typeof fData.method === 'string' ? fData.method : typeof fData.energy_calculation_method === 'string' ? fData.energy_calculation_method : null,
                counterId: typeof fData.counter_id === 'string' ? fData.counter_id : typeof fData.sensor_id === 'string' ? fData.sensor_id : null,
                rawStatus: typeof fData.raw_status === 'string' ? fData.raw_status : null,
                qualityVerdict: typeof fData.quality_verdict === 'string' ? fData.quality_verdict : null,
                reasons: Array.isArray(fData.reasons) ? fData.reasons.map(String) : undefined,
                baselinePowerW: asFiniteNum(fData.baseline_power_w ?? baseline?.power_w),
                baselineUncertaintyW: asFiniteNum(fData.baseline_uncertainty_w ?? baseline?.uncertainty_w),
                preMedianW: asFiniteNum(fData.pre_median_w ?? baseline?.pre_median_w),
                postMedianW: asFiniteNum(fData.post_median_w ?? baseline?.post_median_w),
                preCvPercent: asFiniteNum(fData.pre_cv_percent ?? baseline?.pre_cv_percent),
                postCvPercent: asFiniteNum(fData.post_cv_percent ?? baseline?.post_cv_percent),
                driftPercent: asFiniteNum(fData.drift_percent ?? baseline?.drift_percent),
                snr: asFiniteNum(fData.snr),
                uncertaintyBudget: (rawBudget && typeof rawBudget === 'object' ? rawBudget : null),
                gateConfig: (fData.gate_config && typeof fData.gate_config === 'object' ? fData.gate_config : null),
                protocol: (fData.protocol && typeof fData.protocol === 'object' ? fData.protocol : null),
                provenance: prov
              };
            }
          }
        } catch {
          bridgeClosed = true;
          // fallback below
        }
      }

      if (!energyPayload && executionTarget === 'cloud_model' && cloudAdapter.estimateCloudEnergy) {
        try {
          const est = await cloudAdapter.estimateCloudEnergy({
            provider: cloudProvider,
            model,
            promptTokens: totalPromptTokens,
            completionTokens: totalCompletionTokens,
            durationS: Math.max(0.1, totalLatencyMs / 1000)
          });
          const jVal = Number(est?.total_energy_j ?? est?.energy_j ?? 0);
          if (jVal > 0) {
            energyPayload = {
              grossJ: Math.round(jVal * 1000) / 1000,
              incrementalJ: est?.it_energy_j != null ? Math.round(Number(est.it_energy_j) * 1000) / 1000 : null,
              domain: 'cloud_server',
              qualityBadge: mapBridgeQualityBadge(est, 'cloud_server'),
              method: typeof est?.method === 'string' ? est.method : typeof est?.tier === 'string' ? est.tier : 'cloud_analytical_estimate',
              counterId: null,
              rawStatus: typeof est?.status === 'string' ? est.status : 'QUALIFIED',
              qualityVerdict: 'uncertain',
              provenance: {
                tier: est?.tier ?? null,
                pue: est?.pue ?? null,
                it_energy_j: est?.it_energy_j ?? null,
                prefill_energy_j: est?.prefill_energy_j ?? null,
                decode_energy_j: est?.decode_energy_j ?? null,
                range_min_j: est?.range_min_j ?? null,
                range_max_j: est?.range_max_j ?? null,
                provenance_summary: est?.provenance_summary ?? null
              }
            };
          }
        } catch {
          // fallback below
        }
      }

      if (!energyPayload) {
        // Physics-calibrated token+latency fallback (always UNCERTAIN since unmeasured by hardware counter)
        const baseW = executionTarget === 'cloud_model' ? 18 : 42;
        const simSec = executionTarget === 'simulator'
          ? steps.reduce((acc, s) => acc + s.latencyMs, 0) / 1000 + (totalPromptTokens * 0.0012 + totalCompletionTokens * 0.032)
          : Math.max(0.15, totalLatencyMs / 1000);
        const dom = executionTarget === 'cloud_model' ? 'cloud_server' : 'simulated_physics';
        energyPayload = {
          grossJ: Math.round(simSec * baseW * 100) / 100,
          incrementalJ: Math.round(simSec * (baseW - 14) * 100) / 100,
          domain: dom,
          qualityBadge: mapBridgeQualityBadge(null, dom),
          sessionId: bridgeSessionId,
          method: 'physics_power_time_fallback',
          counterId: null,
          rawStatus: 'ESTIMATED',
          qualityVerdict: 'uncertain'
        };
      }

      // Deterministic unified oracle evaluation when taskMeta is provided
      let verdict: Record<string, unknown> | null = null;
      if (taskMeta) {
        const expIn = (taskMeta.evidence && Object.keys(taskMeta.evidence as Record<string, string>).length > 0
          ? taskMeta.evidence
          : taskMeta.intervention) || {};
        const isDirectNoTool = strategyMeta.track === 'C0';
        const predictedContrastState =
          typeof toolResult?.contrastState === 'string'
            ? toolResult.contrastState
            : typeof toolResult?.normalized_contrast_state === 'string'
              ? toolResult.normalized_contrast_state
              : typeof toolResult?.predictedContrastState === 'string'
                ? toolResult.predictedContrastState
                : null;
        verdict = await runPythonBridge<Record<string, unknown>>({
          action: 'evaluate',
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
          toolError: toolResult?.ok === false ? String(toolResult.error || (Array.isArray(toolResult.errors) ? toolResult.errors.join('; ') : 'error')) : null,
          preToolFailureCategory: preToolFailure,
          requireTool: !isDirectNoTool,
          requireLabel: !isDirectNoTool
        });
      }

      const cauCalls = toolCalls.filter((tc) => tc.name === 'cau_inference' || tc.name === 'pgmpy_sandbox');
      const toolInvocationMode: ToolInvocationMode =
        strategyMeta.track === 'C0' || cauCalls.length === 0
          ? 'none'
          : cauCalls[cauCalls.length - 1].invocationMode ||
            (strategyMeta.track === 'B' ? 'python_orchestrated_call' : 'native_tool_call');

      res.json({
        runId: `mudi_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        timestampUtc: new Date().toISOString(),
        strategyId,
        track: strategyMeta.track,
        toolCaller: strategyMeta.toolCaller,
        toolInvocationMode,
        rawToolCalls: rawToolCallsAll,
        oracleVersion: verdict?.oracleVersion ?? suiteDetail.oracleVersion,
        benchmarkSha256: suiteDetail.benchmarkSha256,
        suiteId,
        networkVariant,
        networkName: netSummary.name,
        networkSha256: netSummary.sha256,
        executionTarget,
        isSimulated: executionTarget === 'simulator',
        model,
        cloudProvider: cloudProvider || null,
        query,
        taskId: taskMeta?.taskId || null,
        ramo: taskMeta?.ramo || null,
        difficulty: taskMeta?.difficulty || null,
        difficultyLabel: taskMeta?.difficultyLabel || null,
        difficultyScore: typeof taskMeta?.difficultyScore === 'number' ? taskMeta.difficultyScore : null,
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
        energy: energyPayload,
        verdict
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'NCAS run failed' });
    } finally {
      if (bridgeSessionId && bridgeUrl && !bridgeClosed) {
        void fetch(`${bridgeUrl.replace(/\/$/, '')}/session/${encodeURIComponent(bridgeSessionId)}/finish`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
          signal: AbortSignal.timeout(4000)
        }).catch(() => undefined);
      }
    }
  });
}
