import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Express, Request, Response } from 'express';

export interface GeneralizationAdapter {
  getBridgeUrl?: () => string | null;
}

const REPO_ROOT = process.cwd();
const GEN_DATA_DIR = path.join(REPO_ROOT, 'mudilab_sut', 'data', 'generalization');
const SCM_BENCH_FILE = path.join(GEN_DATA_DIR, 'scm_continuous_benchmark.json');
const SMT_BENCH_FILE = path.join(GEN_DATA_DIR, 'smt_constraints_benchmark.json');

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
      { cmd: path.join(REPO_ROOT, '.venv', 'Scripts', 'python.exe'), prefixArgs: [] },
      { cmd: path.join(REPO_ROOT, 'venv', 'Scripts', 'python.exe'), prefixArgs: [] },
      { cmd: 'py', prefixArgs: ['-3'] },
      { cmd: 'python', prefixArgs: [] },
      { cmd: 'python3', prefixArgs: [] }
    );
  } else {
    candidates.push(
      { cmd: path.join(REPO_ROOT, '.venv', 'bin', 'python3'), prefixArgs: [] },
      { cmd: path.join(REPO_ROOT, 'venv', 'bin', 'python3'), prefixArgs: [] },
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
      // Try next candidate
    }
  }

  return process.platform === 'win32'
    ? { cmd: 'py', prefixArgs: ['-3'] }
    : { cmd: 'python3', prefixArgs: [] };
}

async function runPythonJson(inlineCode: string, inputPayload?: unknown, timeoutMs = 180_000): Promise<Record<string, unknown>> {
  const py = await resolveWorkingPython();
  return new Promise((resolve, reject) => {
    const child = spawn(py.cmd, [...py.prefixArgs, '-c', inlineCode], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        PYTHONPATH: REPO_ROOT,
        PYTHONDONTWRITEBYTECODE: '1',
        PYTHONIOENCODING: 'utf-8'
      },
      stdio: ['pipe', 'pipe', 'pipe']
    });

    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Python generalization task timed out after ${Math.round(timeoutMs / 1000)}s`));
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(stderr.trim() || stdout.trim() || `Python exited with code ${code}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout.trim()) as Record<string, unknown>);
      } catch (err) {
        reject(new Error(`Invalid JSON from Python: ${err instanceof Error ? err.message : String(err)} | raw=${stdout.slice(0, 300)}`));
      }
    });

    if (inputPayload !== undefined) {
      child.stdin.write(JSON.stringify(inputPayload));
    }
    child.stdin.end();
  });
}

async function ensureBundlesExist(): Promise<void> {
  try {
    await fs.access(SCM_BENCH_FILE);
    await fs.access(SMT_BENCH_FILE);
  } catch {
    await runPythonJson(
      'import json; from mudilab_sut.extensions.generalization_suites import write_generalization_benchmarks; p = write_generalization_benchmarks(); print(json.dumps({k: str(v) for k, v in p.items()}))',
      undefined,
      30_000
    );
  }
}

export function registerGeneralizationRoutes(app: Express, adapter: GeneralizationAdapter = {}): void {
  app.get('/api/ncas-generalization/catalog', async (_req: Request, res: Response) => {
    try {
      await ensureBundlesExist();
      const [scmRaw, smtRaw, caps] = await Promise.all([
        fs.readFile(SCM_BENCH_FILE, 'utf8'),
        fs.readFile(SMT_BENCH_FILE, 'utf8'),
        runPythonJson(
          'import json; from mudilab_sut.extensions.smt_constraints import HAS_Z3; print(json.dumps({"hasZ3": bool(HAS_Z3), "smtBackend": "z3" if HAS_Z3 else "stdlib_smt_exact", "scmBackend": "linear_gaussian_exact + nonlinear_mc"}))',
          undefined,
          10_000
        )
      ]);
      const scm = JSON.parse(scmRaw);
      const smt = JSON.parse(smtRaw);
      res.json({
        capabilities: caps,
        scm,
        smt
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load generalization catalog' });
    }
  });

  app.post('/api/ncas-generalization/probe', async (req: Request, res: Response) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const suiteType = String(body.suiteType || '').trim();
      const taskId = body.taskId ? String(body.taskId).trim() : null;
      const customPayload = body.customPayload ?? null;
      if (suiteType !== 'scm_continuous' && suiteType !== 'smt_constraints') {
        res.status(400).json({ error: 'suiteType must be scm_continuous or smt_constraints' });
        return;
      }
      const out = await runPythonJson(
        [
          'import json, sys',
          'from mudilab_sut.extensions.generalization_runner import probe_generalization_task',
          'payload = json.loads(sys.stdin.read() or "{}")',
          'res = probe_generalization_task(suite_type=payload["suiteType"], task_id=payload.get("taskId"), custom_payload=payload.get("customPayload"))',
          'print(json.dumps(res))'
        ].join('\n'),
        { suiteType, taskId, customPayload },
        30_000
      );
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Probe execution failed' });
    }
  });

  app.post('/api/ncas-generalization/run', async (req: Request, res: Response) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const suiteType = String(body.suiteType || 'scm_continuous').trim();
      if (suiteType !== 'scm_continuous' && suiteType !== 'smt_constraints') {
        res.status(400).json({ error: 'suiteType must be scm_continuous or smt_constraints' });
        return;
      }
      const strategies = Array.isArray(body.strategies) && body.strategies.length > 0
        ? body.strategies.map((s) => String(s))
        : ['C0_direct_llm', 'B3_py_single_pass', 'B5_py_constrained_verified'];
      const model = String(body.model || 'qwen3.5:4b').trim();
      const backend = body.backend === 'llamacpp' ? 'llamacpp' : 'ollama';
      const host = String(
        body.host || (backend === 'llamacpp' ? 'http://127.0.0.1:8081' : 'http://localhost:11434')
      ).trim();
      const split = String(body.split || 'held-out').trim();
      const variant = String(body.variant || 'all').trim();
      const limit = typeof body.limit === 'number' && body.limit > 0 ? Math.floor(body.limit) : null;
      const noThink = body.noThink !== false;
      const useBridge = body.useBridge !== false;
      const bridgeUrl = useBridge && adapter.getBridgeUrl ? adapter.getBridgeUrl() : null;

      const out = await runPythonJson(
        [
          'import json, sys',
          'from mudilab_sut.extensions.generalization_runner import run_paired_campaign',
          'p = json.loads(sys.stdin.read() or "{}")',
          'res = run_paired_campaign(',
          '  suite_type=p["suiteType"],',
          '  strategies=p["strategies"],',
          '  model=p["model"],',
          '  backend=p["backend"],',
          '  host=p["host"],',
          '  split=p["split"],',
          '  variant=p["variant"],',
          '  limit=p.get("limit"),',
          '  no_think=bool(p.get("noThink", True)),',
          '  bridge_url=p.get("bridgeUrl"),',
          ')',
          'print(json.dumps(res))'
        ].join('\n'),
        { suiteType, strategies, model, backend, host, split, variant, limit, noThink, bridgeUrl },
        600_000
      );

      const resultsDir = path.resolve(REPO_ROOT, 'docs', 'results');
      await fs.mkdir(resultsDir, { recursive: true });
      const safeModel = model.replace(/[^a-zA-Z0-9._-]+/g, '_');
      const safeSplit = split.replace(/[^a-zA-Z0-9._-]+/g, '_');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const fileName = `ncas_gen_${suiteType}_${safeSplit}_${safeModel}_${stamp}.json`;
      const absTarget = path.resolve(resultsDir, fileName);
      if (absTarget.startsWith(resultsDir + path.sep)) {
        await fs.writeFile(absTarget, JSON.stringify(out, null, 2), 'utf8');
        out.savedPath = `docs/results/${fileName}`;
      }

      res.json(out);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Generalization campaign failed' });
    }
  });

  app.post('/api/ncas-generalization/run-stream', async (req: Request, res: Response) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const suiteType = String(body.suiteType || 'scm_continuous').trim();
    if (suiteType !== 'scm_continuous' && suiteType !== 'smt_constraints') {
      res.status(400).json({ error: 'suiteType must be scm_continuous or smt_constraints' });
      return;
    }
    const strategies =
      Array.isArray(body.strategies) && body.strategies.length > 0
        ? body.strategies.map((s) => String(s))
        : ['C0_direct_llm', 'B3_py_single_pass', 'B5_py_constrained_verified'];
    const model = String(body.model || 'qwen3.5:4b').trim();
    const backend = body.backend === 'llamacpp' ? 'llamacpp' : 'ollama';
    const host = String(
      body.host || (backend === 'llamacpp' ? 'http://127.0.0.1:8081' : 'http://localhost:11434')
    ).trim();
    const split = String(body.split || 'held-out').trim();
    const variant = String(body.variant || 'all').trim();
    const limit = typeof body.limit === 'number' && body.limit > 0 ? Math.floor(body.limit) : null;
    const noThink = body.noThink !== false;
    const useBridge = body.useBridge !== false;
    const bridgeUrl = useBridge && adapter.getBridgeUrl ? adapter.getBridgeUrl() : null;

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendEvent = (obj: Record<string, unknown>) => {
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify(obj)}\n\n`);
      }
    };

    try {
      const py = await resolveWorkingPython();
      const inlinePy = [
        'import json, sys',
        'from mudilab_sut.extensions.generalization_runner import run_paired_campaign',
        'p = json.loads(sys.stdin.read() or "{}")',
        'def emit(ev):',
        '  sys.stdout.write(json.dumps(ev) + "\\n")',
        '  sys.stdout.flush()',
        'try:',
        '  run_paired_campaign(',
        '    suite_type=p["suiteType"],',
        '    strategies=p["strategies"],',
        '    model=p["model"],',
        '    backend=p["backend"],',
        '    host=p["host"],',
        '    split=p["split"],',
        '    variant=p["variant"],',
        '    limit=p.get("limit"),',
        '    no_think=bool(p.get("noThink", True)),',
        '    bridge_url=p.get("bridgeUrl"),',
        '    on_event=emit,',
        '  )',
        'except Exception as exc:',
        '  emit({"type": "error", "error": str(exc)})',
        '  sys.exit(1)'
      ].join('\n');

      const child = spawn(py.cmd, [...py.prefixArgs, '-u', '-c', inlinePy], {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          PYTHONPATH: REPO_ROOT,
          PYTHONDONTWRITEBYTECODE: '1',
          PYTHONUNBUFFERED: '1',
          PYTHONIOENCODING: 'utf-8'
        },
        stdio: ['pipe', 'pipe', 'pipe']
      });

      let closedByClient = false;
      let finished = false;
      let stdoutBuf = '';
      let stderrBuf = '';

      req.on('close', () => {
        if (!finished) {
          closedByClient = true;
          try {
            child.kill('SIGTERM');
          } catch {
            // ignore
          }
        }
      });

      const pendingSaves: Promise<void>[] = [];

      const handleLine = (line: string) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        let ev: Record<string, unknown>;
        try {
          ev = JSON.parse(trimmed) as Record<string, unknown>;
        } catch {
          sendEvent({ type: 'log', message: trimmed });
          return;
        }
        if (ev.type === 'complete' && ev.report && typeof ev.report === 'object') {
          const reportObj = ev.report as Record<string, unknown>;
          const savePromise = (async () => {
            try {
              const resultsDir = path.resolve(REPO_ROOT, 'docs', 'results');
              await fs.mkdir(resultsDir, { recursive: true });
              const safeModel = model.replace(/[^a-zA-Z0-9._-]+/g, '_');
              const safeSplit = split.replace(/[^a-zA-Z0-9._-]+/g, '_');
              const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
              const fileName = `ncas_gen_${suiteType}_${safeSplit}_${safeModel}_${stamp}.json`;
              const absTarget = path.resolve(resultsDir, fileName);
              if (absTarget.startsWith(resultsDir + path.sep)) {
                await fs.writeFile(absTarget, JSON.stringify(reportObj, null, 2), 'utf8');
                reportObj.savedPath = `docs/results/${fileName}`;
              }
            } catch {
              // Non-fatal save failure
            }
            sendEvent({ type: 'complete', report: reportObj });
          })();
          pendingSaves.push(savePromise);
          return;
        }
        sendEvent(ev);
      };

      child.stdout.on('data', (chunk: Buffer) => {
        stdoutBuf += chunk.toString('utf8');
        let idx = stdoutBuf.indexOf('\n');
        while (idx !== -1) {
          const line = stdoutBuf.slice(0, idx);
          stdoutBuf = stdoutBuf.slice(idx + 1);
          handleLine(line);
          idx = stdoutBuf.indexOf('\n');
        }
      });

      child.stderr.on('data', (chunk: Buffer) => {
        const txt = chunk.toString('utf8');
        stderrBuf = (stderrBuf + txt).slice(-2000);
        for (const l of txt.split(/\r?\n/)) {
          const t = l.trim();
          if (t) sendEvent({ type: 'stderr', message: t });
        }
      });

      child.on('error', (err) => {
        finished = true;
        if (!closedByClient) {
          sendEvent({ type: 'error', error: err.message });
          res.end();
        }
      });

      child.on('close', async (code) => {
        if (stdoutBuf.trim()) handleLine(stdoutBuf);
        await Promise.all(pendingSaves);
        finished = true;
        if (!closedByClient) {
          if (code !== 0 && stderrBuf.trim()) {
            sendEvent({ type: 'error', error: stderrBuf.trim() });
          }
          res.end();
        }
      });

      child.stdin.write(
        JSON.stringify({ suiteType, strategies, model, backend, host, split, variant, limit, noThink, bridgeUrl })
      );
      child.stdin.end();
    } catch (err) {
      sendEvent({ type: 'error', error: err instanceof Error ? err.message : 'Streaming failed' });
      res.end();
    }
  });

  app.get('/api/ncas-generalization/results', async (_req: Request, res: Response) => {
    try {
      const resultsDir = path.resolve(REPO_ROOT, 'docs', 'results');
      await fs.mkdir(resultsDir, { recursive: true });
      const entries = await fs.readdir(resultsDir);
      const matched = entries
        .filter((f) => /^ncas_gen_[a-zA-Z0-9._-]+\.json$/.test(f))
        .sort()
        .reverse();
      const items = await Promise.all(
        matched.map(async (fileName) => {
          const full = path.resolve(resultsDir, fileName);
          const stat = await fs.stat(full);
          return {
            fileName,
            path: `docs/results/${fileName}`,
            sizeBytes: stat.size,
            updatedAt: stat.mtime.toISOString()
          };
        })
      );
      res.json({ results: items });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list saved results' });
    }
  });

  app.get('/api/ncas-generalization/results/:fileName', async (req: Request, res: Response) => {
    try {
      const rawName = String(req.params.fileName || '').trim();
      if (!/^ncas_gen_[a-zA-Z0-9._-]+\.json$/.test(rawName)) {
        res.status(400).json({ error: 'Invalid generalization result filename' });
        return;
      }
      const resultsDir = path.resolve(REPO_ROOT, 'docs', 'results');
      const target = path.resolve(resultsDir, rawName);
      if (!target.startsWith(resultsDir + path.sep)) {
        res.status(400).json({ error: 'Path escapes results directory' });
        return;
      }
      const content = await fs.readFile(target, 'utf8');
      const parsed = JSON.parse(content) as Record<string, unknown>;
      parsed.savedPath = `docs/results/${rawName}`;
      res.json(parsed);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Result not found' });
    }
  });
}
