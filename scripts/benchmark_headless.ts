import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

interface HeadlessOptions {
  mode: 'single' | 'suite';
  model: string;
  prompt: string;
  spec?: string;
  baselineProtocol: 'baseline-v2' | 'baseline-legacy-v1' | 'p1.3';
  baselineType: 'system_idle' | 'resident_floor';
  ollamaHost?: string;
  platform?: string;
  outputDir: string;
  temperature: number;
  numPredict: number;
  dryRun: boolean;
  help: boolean;
}

function parseArgs(argv: string[]): HeadlessOptions {
  const opts: HeadlessOptions = {
    mode: 'single',
    model: 'llama3.2:1b',
    prompt: 'Respond in one line with valid JSON: {"status":"ok"}',
    baselineProtocol: 'baseline-v2',
    baselineType: 'system_idle',
    outputDir: 'casualwatt_v2_runs',
    temperature: 0.0,
    numPredict: 160,
    dryRun: false,
    help: false
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--no-ui') {
      // Explicit headless mode marker
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--mode' && (next === 'single' || next === 'suite')) {
      opts.mode = next;
      i++;
    } else if (arg === '--model' && next) {
      opts.model = next;
      i++;
    } else if (arg === '--prompt' && next) {
      opts.prompt = next;
      i++;
    } else if (arg === '--spec' && next) {
      opts.spec = next;
      i++;
    } else if (
      arg === '--baseline-protocol' &&
      (next === 'baseline-v2' || next === 'baseline-legacy-v1' || next === 'p1.3')
    ) {
      opts.baselineProtocol = next;
      i++;
    } else if (
      arg === '--baseline-type' &&
      (next === 'system_idle' || next === 'resident_floor')
    ) {
      opts.baselineType = next;
      i++;
    } else if (arg === '--ollama-host' && next) {
      opts.ollamaHost = next;
      i++;
    } else if (arg === '--platform' && next) {
      opts.platform = next;
      i++;
    } else if (arg === '--output-dir' && next) {
      opts.outputDir = next;
      i++;
    } else if (arg === '--temperature' && next && Number.isFinite(Number(next))) {
      opts.temperature = Number(next);
      i++;
    } else if (arg === '--num-predict' && next && Number.isInteger(Number(next))) {
      opts.numPredict = Number(next);
      i++;
    }
  }

  return opts;
}

async function detectLocalWebServerActive(): Promise<boolean> {
  const port = Number(process.env.PORT) || 3000;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 500);
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: controller.signal });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

function printHelp(): void {
  console.log(`CasualWatt V3 Headless Benchmark Launcher (--no-ui)

Usage:
  npm run benchmark:headless -- [options]

Options:
  --no-ui                        Execute in Benchmark Headless mode (zero UI polling/charting)
  --mode single|suite            Single Ollama run (default) or JSON suite experiment
  --model <tag>                  Ollama model tag (default: llama3.2:1b)
  --prompt <text>                Prompt text for --mode single
  --spec <path.json>             Experiment spec JSON path for --mode suite
  --baseline-protocol <name>     baseline-v2 (3s+ pre/post) | p1.3 | baseline-legacy-v1 (3x30s)
  --baseline-type <type>         system_idle | resident_floor
  --ollama-host <url>            Override Ollama endpoint (default: OLLAMA_HOST / localhost:11434)
  --platform <id>                Override energy counter backend (e.g. windows_emi, linux_rapl)
  --output-dir <dir>             Canonical output directory (default: casualwatt_v2_runs)
  --dry-run                      Print resolved Python metrology invocation without running sensors`);
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  if (!/^[A-Za-z0-9._:/-]+$/.test(opts.model)) {
    throw new Error(`Invalid model identifier: ${opts.model}`);
  }

  const webServerActive = await detectLocalWebServerActive();
  const pyArgs: string[] = ['-m', 'casualwatt.cli'];

  if (opts.mode === 'suite') {
    if (!opts.spec) {
      throw new Error('--mode suite requires --spec <path/to/experiment_spec.json>');
    }
    const resolvedSpec = path.resolve(opts.spec);
    if (!fs.existsSync(resolvedSpec)) {
      throw new Error(`Experiment spec not found: ${resolvedSpec}`);
    }
    pyArgs.push(
      'experiment',
      '--spec',
      resolvedSpec,
      '--output-dir',
      opts.outputDir,
      '--baseline-protocol',
      opts.baselineProtocol,
      '--baseline-type',
      opts.baselineType,
      '--execution-mode',
      'benchmark_headless'
    );
  } else {
    pyArgs.push(
      'measure-ollama',
      '--model',
      opts.model,
      '--prompt',
      opts.prompt,
      '--output-dir',
      opts.outputDir,
      '--temperature',
      String(opts.temperature),
      '--num-predict',
      String(opts.numPredict),
      '--baseline-protocol',
      opts.baselineProtocol,
      '--baseline-type',
      opts.baselineType,
      '--execution-mode',
      'benchmark_headless'
    );
    if (opts.ollamaHost) {
      pyArgs.push('--ollama-host', opts.ollamaHost);
    }
  }

  if (opts.platform) {
    pyArgs.push('--platform', opts.platform);
  }
  if (webServerActive) {
    pyArgs.push('--web-server-active');
  }

  const pyRoot = path.resolve(process.cwd(), 'casualwatt_core', 'src');
  const pythonBin = process.env.CASUALWATT_PYTHON || 'python3';

  console.log('[CasualWatt] Mode: BENCHMARK_HEADLESS (--no-ui)');
  console.log(`[CasualWatt] Baseline Protocol: ${opts.baselineProtocol} (${opts.baselineType})`);
  console.log(`[CasualWatt] Host Web Server Active: ${webServerActive ? 'YES (recorded in provenance)' : 'NO'}`);

  if (opts.dryRun) {
    console.log('[CasualWatt] Dry-run command:', pythonBin, pyArgs.join(' '));
    return;
  }

  const res = spawnSync(pythonBin, pyArgs, {
    stdio: 'inherit',
    shell: false,
    env: {
      ...process.env,
      PYTHONPATH: process.env.PYTHONPATH ? `${pyRoot}${path.delimiter}${process.env.PYTHONPATH}` : pyRoot
    }
  });

  if (res.error) {
    throw res.error;
  }
  process.exit(res.status ?? 0);
}

main().catch((err) => {
  console.error('casualwatt benchmark:headless error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
