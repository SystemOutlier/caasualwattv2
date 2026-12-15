import express, { Request, Response } from 'express';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import { execFile, spawn, spawnSync, ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import crypto from 'node:crypto';
import { GoogleGenAI, Type } from '@google/genai';
import {
  buildSemanticJudgePrompt,
  evaluateSemanticJudgeResponse
} from './src/utils/semanticJudge';
import type { MaefSemanticJudgeRequest, MaefTaskClass } from './src/types';
import { registerMudilabRoutes } from './src/server/mudilabService';
import { registerGeneralizationRoutes } from './src/server/ncasGeneralizationService';
import { registerThesisAuditRoutes } from './src/server/thesisAuditService';

const execFileAsync = promisify(execFile);

interface PythonCommandSpec {
  cmd: string;
  prefixArgs: string[];
}

let cachedPythonCommand: PythonCommandSpec | null = null;

async function resolvePythonCommand(): Promise<PythonCommandSpec> {
  if (cachedPythonCommand) return cachedPythonCommand;

  const envOverride = (process.env.CASUALWATT_PYTHON || process.env.PYTHON || '').trim();
  const candidates: PythonCommandSpec[] = [];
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
      { cmd: 'python', prefixArgs: [] }
    );
  }

  for (const candidate of candidates) {
    try {
      await execFileAsync(candidate.cmd, [...candidate.prefixArgs, '--version'], {
        timeout: 2_500,
        maxBuffer: 64 * 1024
      });
      cachedPythonCommand = candidate;
      return candidate;
    } catch {
      // Try next candidate
    }
  }

  return process.platform === 'win32'
    ? { cmd: 'python', prefixArgs: [] }
    : { cmd: 'python3', prefixArgs: [] };
}

function buildPythonChildEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH:
      process.platform === 'win32'
        ? process.env.PATH || process.env.Path || ''
        : process.env.PATH || '/usr/bin:/bin:/usr/local/bin',
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONNOUSERSITE: '1',
    PYTHONIOENCODING: 'utf-8',
    LC_ALL: 'C.UTF-8'
  };
  if (process.platform === 'win32') {
    for (const key of ['SystemRoot', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'PATHEXT']) {
      if (process.env[key]) env[key] = process.env[key];
    }
  }
  return { ...env, ...extra };
}

function requireOptionalApiToken(req: Request, res: Response): boolean {
  const expected = (process.env.CASUALWATT_API_TOKEN || '').trim();
  if (!expected) return true;

  const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : '';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  const supplied = match ? match[1].trim() : '';
  if (!supplied) {
    res.status(401).json({ error: 'Unauthorized: valid Bearer token required.' });
    return false;
  }

  const expectedDigest = crypto.createHash('sha256').update(expected, 'utf8').digest();
  const suppliedDigest = crypto.createHash('sha256').update(supplied, 'utf8').digest();
  if (!crypto.timingSafeEqual(expectedDigest, suppliedDigest)) {
    res.status(401).json({ error: 'Unauthorized: invalid Bearer token.' });
    return false;
  }
  return true;
}

type CloudProviderId =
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

type CloudProviderCapability = 'chat_completions' | 'video_impacts';

interface ProviderSpec {
  id: CloudProviderId;
  label: string;
  envVar: string;
  endpointEnvVar?: string;
  capability: CloudProviderCapability;
  isEcoLogitsNative: boolean;
  allowCustomModels?: boolean;
  defaultModel: string;
  models: string[];
}

const ALLOWLISTED_PROVIDERS: Record<CloudProviderId, ProviderSpec> = {
  gemini: {
    id: 'gemini',
    label: 'Google Gemini (GenAI)',
    envVar: 'GEMINI_API_KEY',
    capability: 'chat_completions',
    isEcoLogitsNative: true,
    defaultModel: 'gemini-2.5-flash',
    models: [
      'gemini-2.5-flash',
      'gemini-2.5-pro',
      'gemini-2.0-flash',
      'gemini-1.5-pro',
      'gemini-1.5-flash',
      'gemini-4-hydrogen',
      'gemini-3.1-flash-lite'
    ]
  },
  groq: {
    id: 'groq',
    label: 'Groq Cloud (EcoLogits/Roofline)',
    envVar: 'GROQ_API_KEY',
    capability: 'chat_completions',
    isEcoLogitsNative: false,
    allowCustomModels: true,
    defaultModel: 'llama-3.1-8b-instant',
    models: [
      'llama-3.1-8b-instant',
      'llama-3.3-70b-versatile',
      'mixtral-8x7b-32768',
      'gemma2-9b-it',
      'qwen/qwen3-32b'
    ]
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter (EcoLogits/Roofline)',
    envVar: 'OPENROUTER_API_KEY',
    capability: 'chat_completions',
    isEcoLogitsNative: false,
    allowCustomModels: true,
    defaultModel: 'nvidia/nemotron-3.5-super-vl:free',
    models: [
      'nvidia/nemotron-3.5-super-vl:free',
      'meta-llama/llama-3.3-70b-instruct:free',
      'meta-llama/llama-3.1-8b-instruct:free',
      'qwen/qwen-2.5-7b-instruct:free',
      'mistralai/mixtral-8x7b-instruct',
      'deepseek/deepseek-chat',
      'openai/gpt-4o-mini',
      'anthropic/claude-3.5-sonnet',
      'google/gemini-2.0-flash-001'
    ]
  },
  nvidia: {
    id: 'nvidia',
    label: 'NVIDIA NIM (integrate.api.nvidia.com)',
    envVar: 'NVIDIA_API_KEY',
    capability: 'chat_completions',
    isEcoLogitsNative: false,
    allowCustomModels: true,
    defaultModel: 'nvidia/nemotron-3.5-bolt-e4b',
    models: [
      'nvidia/nemotron-3.5-bolt-e4b',
      'nvidia/nemotron-3.5-super-vl-120b-a12b',
      'mistralai/mistral-large-4-1t-a52b',
      'thinkingmachines/inkling-2-small'
    ]
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    envVar: 'OPENAI_API_KEY',
    capability: 'chat_completions',
    isEcoLogitsNative: true,
    defaultModel: 'gpt-4o-mini',
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'gpt-4.1', 'o3-mini', 'gpt-3.5-turbo']
  },
  azure_openai: {
    id: 'azure_openai',
    label: 'Azure OpenAI',
    envVar: 'AZURE_OPENAI_API_KEY',
    endpointEnvVar: 'AZURE_OPENAI_ENDPOINT',
    capability: 'chat_completions',
    isEcoLogitsNative: true,
    allowCustomModels: true,
    defaultModel: 'gpt-4o-mini',
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini']
  },
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic',
    envVar: 'ANTHROPIC_API_KEY',
    capability: 'chat_completions',
    isEcoLogitsNative: true,
    defaultModel: 'claude-3-5-haiku-20241022',
    models: [
      'claude-3-5-haiku-20241022',
      'claude-3-5-sonnet-20241022',
      'claude-sonnet-4-20250514',
      'claude-3-7-sonnet-20250219',
      'claude-3-opus-20240229'
    ]
  },
  mistral: {
    id: 'mistral',
    label: 'Mistral AI',
    envVar: 'MISTRAL_API_KEY',
    capability: 'chat_completions',
    isEcoLogitsNative: true,
    defaultModel: 'mistral-small-latest',
    models: [
      'mistral-small-latest',
      'mistral-medium-latest',
      'mistral-large-latest',
      'open-mixtral-8x7b',
      'codestral-latest'
    ]
  },
  cohere: {
    id: 'cohere',
    label: 'Cohere',
    envVar: 'COHERE_API_KEY',
    capability: 'chat_completions',
    isEcoLogitsNative: true,
    defaultModel: 'command-a-03-2025',
    models: ['command-a-03-2025', 'command-r-plus', 'command-r', 'command-r7b-12-2024']
  },
  huggingface: {
    id: 'huggingface',
    label: 'Hugging Face Hub',
    envVar: 'HF_TOKEN',
    capability: 'chat_completions',
    isEcoLogitsNative: true,
    allowCustomModels: true,
    defaultModel: 'meta-llama/Llama-3.3-70B-Instruct',
    models: [
      'meta-llama/Llama-3.3-70B-Instruct',
      'meta-llama/Llama-3.1-8B-Instruct',
      'Qwen/Qwen2.5-7B-Instruct',
      'mistralai/Mixtral-8x7B-Instruct-v0.1',
      'deepseek-ai/DeepSeek-V3'
    ]
  },
  litellm: {
    id: 'litellm',
    label: 'LiteLLM Proxy',
    envVar: 'LITELLM_API_KEY',
    endpointEnvVar: 'LITELLM_BASE_URL',
    capability: 'chat_completions',
    isEcoLogitsNative: true,
    allowCustomModels: true,
    defaultModel: 'openai/gpt-4o-mini',
    models: [
      'openai/gpt-4o-mini',
      'anthropic/claude-3-5-haiku-20241022',
      'groq/llama-3.3-70b-versatile',
      'openrouter/anthropic/claude-3.5-sonnet'
    ]
  },
  bytedance: {
    id: 'bytedance',
    label: 'ByteDance (EcoLogits video_impacts)',
    envVar: 'ANALYTICAL_VIDEO_C5',
    capability: 'video_impacts',
    isEcoLogitsNative: true,
    defaultModel: 'seedance-1.0-lite',
    models: ['seedance-1.0-lite']
  },
  kling_ai: {
    id: 'kling_ai',
    label: 'Kling AI (EcoLogits video_impacts)',
    envVar: 'ANALYTICAL_VIDEO_C5',
    capability: 'video_impacts',
    isEcoLogitsNative: true,
    defaultModel: 'kling-1.6',
    models: ['kling-1.6']
  },
  runway: {
    id: 'runway',
    label: 'Runway (EcoLogits video_impacts)',
    envVar: 'ANALYTICAL_VIDEO_C5',
    capability: 'video_impacts',
    isEcoLogitsNative: true,
    defaultModel: 'gen-4-turbo',
    models: ['gen-4-turbo']
  }
};

const RESULTS_BASE_DIR = path.resolve(process.cwd(), 'casualwatt_v2_runs', 'ui_results');
const CAMPAIGNS_BASE_DIR = path.resolve(process.cwd(), 'casualwatt_v2_runs', 'thesis_campaigns');
const LOCAL_THESIS_RESULTS_DIR = path.resolve(process.cwd(), 'thesis_results');
const SAFE_ID_REGEX = /^[A-Za-z0-9._-]{1,120}$/;

function isCloudProviderId(value: unknown): value is CloudProviderId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ALLOWLISTED_PROVIDERS, value);
}

function getSafeResultPath(id: string, ext: '.json' | '.csv'): string {
  if (!SAFE_ID_REGEX.test(id)) {
    throw new Error('Invalid result identifier');
  }
  const resolved = path.resolve(RESULTS_BASE_DIR, `${id}${ext}`);
  if (!resolved.startsWith(RESULTS_BASE_DIR + path.sep)) {
    throw new Error('Path escapes results directory');
  }
  return resolved;
}

function getSafeCampaignPath(id: string, baseDir: string = CAMPAIGNS_BASE_DIR): string {
  if (!SAFE_ID_REGEX.test(id)) {
    throw new Error('Invalid campaign identifier');
  }
  const resolved = path.resolve(baseDir, `${id}.json`);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Path escapes campaign directory');
  }
  return resolved;
}

function sanitizeFileId(rawId: unknown): string {
  const base = typeof rawId === 'string' && rawId.trim() ? rawId.trim() : `cw_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 100);
  return cleaned || `cw_${Date.now().toString(36)}`;
}

function estimateTokensFallback(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.max(1, Math.ceil(trimmed.length / 4));
}

function isPrivateOrMetadataHost(hostname: string, allowLoopback: boolean): boolean {
  const lower = hostname.toLowerCase();
  if (lower === '169.254.169.254' || lower === 'metadata.google.internal' || lower.startsWith('169.254.')) {
    return true;
  }
  if (allowLoopback) {
    return false;
  }
  if (
    lower === 'localhost' ||
    lower === '::1' ||
    lower === '[::1]' ||
    lower === '0.0.0.0' ||
    lower.startsWith('127.') ||
    lower.startsWith('10.') ||
    lower.startsWith('192.168.') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(lower)) {
    return true;
  }
  return false;
}

function validateServerEndpointUrl(raw: string | undefined, requireHttps: boolean): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.username || parsed.password) return null;
    if (requireHttps && parsed.protocol !== 'https:') return null;
    if (!requireHttps && parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (isPrivateOrMetadataHost(parsed.hostname, !requireHttps)) return null;
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

interface ResolvedNetworkConfig {
  host: string;
  port: number;
  bindOrigin: 'cli' | 'env' | 'auto-container' | 'auto-local';
  dockerOrLabDetected: boolean;
}

function detectContainerOrCloudRuntime(): boolean {
  return Boolean(
    process.env.K_SERVICE ||
      process.env.CLOUD_RUN ||
      process.env.CODESPACES ||
      process.env.DOCKER_CONTAINER ||
      process.env.KUBERNETES_SERVICE_HOST ||
      fsSync.existsSync('/.dockerenv')
  );
}

function parseCliNetworkFlag(argv: string[], flag: string): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === flag && i + 1 < argv.length && argv[i + 1]) {
      return argv[i + 1].trim();
    }
    if (arg.startsWith(`${flag}=`)) {
      const value = arg.slice(flag.length + 1).trim();
      if (value) return value;
    }
  }
  return undefined;
}

function resolveNetworkConfig(argv: string[] = process.argv.slice(2)): ResolvedNetworkConfig {
  const dockerOrLabDetected = detectContainerOrCloudRuntime();
  const cliHost = parseCliNetworkFlag(argv, '--host');
  const envHost = typeof process.env.HOST === 'string' && process.env.HOST.trim() ? process.env.HOST.trim() : undefined;

  let host: string;
  let bindOrigin: ResolvedNetworkConfig['bindOrigin'];
  if (cliHost) {
    host = cliHost;
    bindOrigin = 'cli';
  } else if (envHost) {
    host = envHost;
    bindOrigin = 'env';
  } else if (dockerOrLabDetected) {
    host = '0.0.0.0';
    bindOrigin = 'auto-container';
  } else {
    host = '127.0.0.1';
    bindOrigin = 'auto-local';
  }

  if (!/^[A-Za-z0-9.:[\]-]{1,128}$/.test(host)) {
    throw new Error(`Invalid bind host: ${host}`);
  }

  const cliPortRaw = parseCliNetworkFlag(argv, '--port');
  const parsedPort = Number(cliPortRaw || process.env.PORT || 3000);
  const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 3000;

  return { host, port, bindOrigin, dockerOrLabDetected };
}

function resolveValidatedBridgeTarget(): { targetUrl: string | null; error?: string } {
  const raw = (process.env.CASUALWATT_BRIDGE_URL || 'http://127.0.0.1:8765').trim();
  const allowedEnv = (process.env.CASUALWATT_BRIDGE_ALLOWED_HOSTS || '127.0.0.1,localhost,::1,[::1]')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  const allowedHosts = new Set<string>(allowedEnv);

  try {
    const parsed = new URL(raw);
    if (parsed.username || parsed.password) {
      return { targetUrl: null, error: 'Bridge URL must not include embedded credentials.' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { targetUrl: null, error: 'Bridge URL scheme must be http or https.' };
    }
    const hostname = parsed.hostname.toLowerCase();
    if (hostname === '169.254.169.254' || hostname === 'metadata.google.internal' || hostname.startsWith('169.254.')) {
      return { targetUrl: null, error: 'Bridge URL cannot point to link-local metadata endpoints.' };
    }
    if (!allowedHosts.has(hostname)) {
      return {
        targetUrl: null,
        error: `Bridge host "${hostname}" is not in CASUALWATT_BRIDGE_ALLOWED_HOSTS.`
      };
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return { targetUrl: `${parsed.origin}${cleanPath}` };
  } catch {
    return { targetUrl: null, error: 'Invalid CASUALWATT_BRIDGE_URL format.' };
  }
}

function isAllowedBridgeSubpath(subpath: string): boolean {
  if (subpath === '/health' || subpath === '/probe' || subpath === '/session/begin' || subpath === '/results') {
    return true;
  }
  if (/^\/session\/[A-Za-z0-9._-]{1,120}\/(mark|finish)$/.test(subpath)) {
    return true;
  }
  if (/^\/results\/[A-Za-z0-9._-]{1,120}$/.test(subpath)) {
    return true;
  }
  return false;
}

interface BridgeEnsureResult {
  ok: boolean;
  running: boolean;
  started?: boolean;
  alreadyRunning?: boolean;
  managedByServer: boolean;
  pid: number | null;
  targetUrl: string | null;
  error?: string;
}

const managedBridgeState: {
  child: ChildProcess | null;
  pid: number | null;
  startedAt: string | null;
  lastError: string | null;
  lastExitCode: number | null;
  stderrLines: string[];
  startPromise: Promise<BridgeEnsureResult> | null;
} = {
  child: null,
  pid: null,
  startedAt: null,
  lastError: null,
  lastExitCode: null,
  stderrLines: [],
  startPromise: null
};

let bridgeCleanupRegistered = false;

function registerBridgeExitCleanup() {
  if (bridgeCleanupRegistered) return;
  bridgeCleanupRegistered = true;
  const cleanup = () => {
    for (const child of [managedBridgeState.child, managedOllamaState.child, managedLlamaServerState.child]) {
      if (child && !child.killed) {
        terminateProcessTree(child.pid ?? null, child);
      }
    }
  };
  process.once('exit', cleanup);
  process.once('SIGINT', () => {
    cleanup();
    process.exit(0);
  });
  process.once('SIGTERM', () => {
    cleanup();
    process.exit(0);
  });
}

function parseLoopbackBridgeHostPort(targetUrl: string): { host: string; port: number } | null {
  try {
    const parsed = new URL(targetUrl);
    const hostname = parsed.hostname.toLowerCase();
    const isLoopback =
      hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '[::1]';
    if (!isLoopback) return null;
    const cleanHost = hostname.replace(/^\[|\]$/g, '');
    const port = parsed.port ? Number(parsed.port) : 8765;
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
    return { host: cleanHost, port };
  } catch {
    return null;
  }
}

async function probeBridgeHealth(targetUrl: string, timeoutMs = 800): Promise<boolean> {
  try {
    const res = await fetch(`${targetUrl}/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs)
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureSensorBridgeRunning(): Promise<BridgeEnsureResult> {
  if (managedBridgeState.startPromise) {
    return managedBridgeState.startPromise;
  }

  const run = async (): Promise<BridgeEnsureResult> => {
    const { targetUrl, error } = resolveValidatedBridgeTarget();
    if (!targetUrl) {
      return {
        ok: false,
        running: false,
        managedByServer: Boolean(managedBridgeState.child),
        pid: managedBridgeState.pid,
        targetUrl: null,
        error: error || 'Sensor Bridge target URL is invalid.'
      };
    }

    if (await probeBridgeHealth(targetUrl, 800)) {
      return {
        ok: true,
        running: true,
        alreadyRunning: true,
        managedByServer: Boolean(managedBridgeState.child),
        pid: managedBridgeState.pid,
        targetUrl
      };
    }

    const loopback = parseLoopbackBridgeHostPort(targetUrl);
    if (!loopback) {
      return {
        ok: false,
        running: false,
        managedByServer: false,
        pid: null,
        targetUrl,
        error: 'Sensor Bridge target is remote and cannot be auto-started locally.'
      };
    }

    const coreSrcDir = path.resolve(process.cwd(), 'casualwatt_core', 'src');
    if (!fsSync.existsSync(coreSrcDir)) {
      const msg = 'casualwatt_core/src directory not found in workspace.';
      managedBridgeState.lastError = msg;
      return {
        ok: false,
        running: false,
        managedByServer: false,
        pid: null,
        targetUrl,
        error: msg
      };
    }

    registerBridgeExitCleanup();

    // Terminate stale dead reference if any
    if (managedBridgeState.child && !managedBridgeState.child.killed) {
      try {
        managedBridgeState.child.kill('SIGTERM');
      } catch {
        // ignore
      }
      managedBridgeState.child = null;
      managedBridgeState.pid = null;
    }

    const py = await resolvePythonCommand();
    const bridgeToken = (process.env.CASUALWATT_BRIDGE_TOKEN || '').trim();
    const extraEnv: Record<string, string> = {
      PYTHONPATH: coreSrcDir
    };
    if (bridgeToken) {
      extraEnv.CASUALWATT_BRIDGE_TOKEN = bridgeToken;
    }

    managedBridgeState.stderrLines = [];
    managedBridgeState.lastError = null;
    managedBridgeState.lastExitCode = null;

    let child: ChildProcess;
    try {
      child = spawn(
        py.cmd,
        [...py.prefixArgs, '-m', 'casualwatt.cli', 'bridge', '--host', loopback.host, '--port', String(loopback.port)],
        {
          cwd: process.cwd(),
          env: buildPythonChildEnv(extraEnv),
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true
        }
      );
    } catch (spawnErr) {
      const msg = spawnErr instanceof Error ? spawnErr.message : 'Failed to spawn Python Sensor Bridge.';
      managedBridgeState.lastError = msg;
      return {
        ok: false,
        running: false,
        managedByServer: false,
        pid: null,
        targetUrl,
        error: msg
      };
    }

    managedBridgeState.child = child;
    managedBridgeState.pid = child.pid ?? null;
    managedBridgeState.startedAt = new Date().toISOString();

    let exitedEarly = false;
    let spawnErrorMsg: string | null = null;

    const pushLog = (chunk: Buffer | string) => {
      const lines = String(chunk)
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length > 0) {
        managedBridgeState.stderrLines = [...managedBridgeState.stderrLines, ...lines].slice(-20);
      }
    };

    child.stdout?.on('data', pushLog);
    child.stderr?.on('data', pushLog);
    child.on('error', (err) => {
      spawnErrorMsg = err.message;
      managedBridgeState.lastError = err.message;
      exitedEarly = true;
      if (managedBridgeState.child === child) {
        managedBridgeState.child = null;
        managedBridgeState.pid = null;
      }
    });
    child.on('exit', (code) => {
      exitedEarly = true;
      managedBridgeState.lastExitCode = code;
      if (managedBridgeState.child === child) {
        managedBridgeState.child = null;
        managedBridgeState.pid = null;
      }
    });

    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      if (await probeBridgeHealth(targetUrl, 500)) {
        return {
          ok: true,
          running: true,
          started: true,
          managedByServer: true,
          pid: managedBridgeState.pid,
          targetUrl
        };
      }
      if (exitedEarly) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    const tail = managedBridgeState.stderrLines.slice(-4).join(' | ');
    const errMsg =
      spawnErrorMsg ||
      (tail ? `Sensor Bridge failed to start: ${tail}` : 'Timed out waiting for Python Sensor Bridge /health.');
    managedBridgeState.lastError = errMsg;
    return {
      ok: false,
      running: false,
      managedByServer: Boolean(managedBridgeState.child),
      pid: managedBridgeState.pid,
      targetUrl,
      error: errMsg
    };
  };

  managedBridgeState.startPromise = run().finally(() => {
    managedBridgeState.startPromise = null;
  });
  return managedBridgeState.startPromise;
}

function stopManagedSensorBridge(): boolean {
  const child = managedBridgeState.child;
  if (!child) return false;
  try {
    child.kill('SIGTERM');
  } catch {
    // ignore
  }
  managedBridgeState.child = null;
  managedBridgeState.pid = null;
  return true;
}

type OllamaBackendCode =
  | 'ok'
  | 'no_models'
  | 'not_installed'
  | 'remote_host'
  | 'port_in_use'
  | 'start_failed';

interface OllamaEnsureResult {
  ok: boolean;
  running: boolean;
  started?: boolean;
  alreadyRunning?: boolean;
  managedByServer: boolean;
  pid: number | null;
  targetUrl: string | null;
  binaryFound: boolean;
  binaryVersion?: string | null;
  version?: string | null;
  modelCount?: number;
  code: OllamaBackendCode;
  error?: string;
  suggestion?: string;
}

const managedOllamaState: {
  child: ChildProcess | null;
  pid: number | null;
  startedAt: string | null;
  binaryFound: boolean;
  binaryVersion: string | null;
  lastCode: OllamaBackendCode | null;
  lastError: string | null;
  lastSuggestion: string | null;
  lastExitCode: number | null;
  stderrLines: string[];
  startPromise: Promise<OllamaEnsureResult> | null;
} = {
  child: null,
  pid: null,
  startedAt: null,
  binaryFound: false,
  binaryVersion: null,
  lastCode: null,
  lastError: null,
  lastSuggestion: null,
  lastExitCode: null,
  stderrLines: [],
  startPromise: null
};

function resolveValidatedOllamaTarget(): { targetUrl: string | null; error?: string } {
  const rawEnv = (process.env.CASUALWATT_OLLAMA_URL || process.env.OLLAMA_HOST || 'http://127.0.0.1:11434').trim();
  const normalized = /^https?:\/\//i.test(rawEnv) ? rawEnv : `http://${rawEnv}`;
  try {
    const parsed = new URL(normalized);
    if (parsed.username || parsed.password) {
      return { targetUrl: null, error: 'Ollama URL must not include embedded credentials.' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { targetUrl: null, error: 'Ollama URL scheme must be http or https.' };
    }
    const hostname = parsed.hostname.toLowerCase();
    if (hostname === '169.254.169.254' || hostname === 'metadata.google.internal' || hostname.startsWith('169.254.')) {
      return { targetUrl: null, error: 'Ollama URL cannot point to link-local metadata endpoints.' };
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return { targetUrl: `${parsed.origin}${cleanPath}` };
  } catch {
    return { targetUrl: null, error: 'Invalid OLLAMA_HOST / CASUALWATT_OLLAMA_URL format.' };
  }
}

function parseLoopbackOllamaHostPort(targetUrl: string): { host: string; port: number } | null {
  try {
    const parsed = new URL(targetUrl);
    const hostname = parsed.hostname.toLowerCase();
    const isLoopback =
      hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '[::1]';
    if (!isLoopback) return null;
    const cleanHost = hostname.replace(/^\[|\]$/g, '');
    const port = parsed.port ? Number(parsed.port) : 11434;
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
    return { host: cleanHost, port };
  } catch {
    return null;
  }
}

async function resolveOllamaBinary(): Promise<{ found: boolean; cmd?: string; version?: string }> {
  const candidates: string[] = [];
  const envBin = (process.env.CASUALWATT_OLLAMA_BIN || '').trim();
  if (envBin) candidates.push(envBin);
  candidates.push('ollama');

  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || '';
    if (localAppData) {
      candidates.push(path.join(localAppData, 'Programs', 'Ollama', 'ollama.exe'));
    }
    const programFiles = process.env.ProgramFiles || '';
    if (programFiles) {
      candidates.push(path.join(programFiles, 'Ollama', 'ollama.exe'));
    }
  } else {
    candidates.push('/usr/local/bin/ollama', '/opt/homebrew/bin/ollama', '/usr/bin/ollama');
  }

  const seen = new Set<string>();
  for (const cmd of candidates) {
    if (!cmd || seen.has(cmd)) continue;
    seen.add(cmd);
    if (path.isAbsolute(cmd) && !fsSync.existsSync(cmd)) continue;
    try {
      const { stdout, stderr } = await execFileAsync(cmd, ['--version'], {
        timeout: 2_500,
        maxBuffer: 64 * 1024
      });
      const rawVer = String(stdout || stderr || '').trim();
      managedOllamaState.binaryFound = true;
      managedOllamaState.binaryVersion = rawVer || 'installed';
      return { found: true, cmd, version: rawVer || 'installed' };
    } catch {
      // try next candidate
    }
  }

  managedOllamaState.binaryFound = false;
  managedOllamaState.binaryVersion = null;
  return { found: false };
}

function buildOllamaChildEnv(host: string, port: number): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  env.OLLAMA_ORIGINS = '*';
  env.OLLAMA_MAX_QUEUE = '1';
  env.OLLAMA_HOST = `${host}:${port}`;
  return env;
}

async function probeOllamaServer(
  targetUrl: string,
  timeoutMs = 900
): Promise<{ reachable: boolean; version?: string; modelCount?: number }> {
  try {
    const [verRes, tagsRes] = await Promise.allSettled([
      fetch(`${targetUrl}/api/version`, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) }),
      fetch(`${targetUrl}/api/tags`, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) })
    ]);

    const verOk = verRes.status === 'fulfilled' && verRes.value.ok;
    const tagsOk = tagsRes.status === 'fulfilled' && tagsRes.value.ok;
    if (!verOk && !tagsOk) return { reachable: false };

    let version: string | undefined;
    if (verOk) {
      const verJson = (await verRes.value.json().catch(() => ({}))) as { version?: string };
      if (typeof verJson.version === 'string') version = verJson.version;
    }

    let modelCount: number | undefined;
    if (tagsOk) {
      const tagsJson = (await tagsRes.value.json().catch(() => ({}))) as { models?: unknown[] };
      if (Array.isArray(tagsJson.models)) modelCount = tagsJson.models.length;
    }

    return { reachable: true, version, modelCount };
  } catch {
    return { reachable: false };
  }
}

async function ensureOllamaRunning(): Promise<OllamaEnsureResult> {
  if (managedOllamaState.startPromise) {
    return managedOllamaState.startPromise;
  }

  const run = async (): Promise<OllamaEnsureResult> => {
    const { targetUrl, error } = resolveValidatedOllamaTarget();
    if (!targetUrl) {
      const suggestion = 'Verifica OLLAMA_HOST o CASUALWATT_OLLAMA_URL (es. http://127.0.0.1:11434).';
      managedOllamaState.lastCode = 'start_failed';
      managedOllamaState.lastError = error || 'Invalid Ollama URL.';
      managedOllamaState.lastSuggestion = suggestion;
      return {
        ok: false,
        running: false,
        managedByServer: Boolean(managedOllamaState.child),
        pid: managedOllamaState.pid,
        targetUrl: null,
        binaryFound: managedOllamaState.binaryFound,
        binaryVersion: managedOllamaState.binaryVersion,
        code: 'start_failed',
        error: managedOllamaState.lastError,
        suggestion
      };
    }

    const existing = await probeOllamaServer(targetUrl, 900);
    if (existing.reachable) {
      const noModels = existing.modelCount === 0;
      const code: OllamaBackendCode = noModels ? 'no_models' : 'ok';
      const suggestion = noModels
        ? 'Ollama è attivo ma non ha modelli scaricati: esegui "ollama pull llama3.2:1b" nel terminale.'
        : undefined;
      managedOllamaState.lastCode = code;
      managedOllamaState.lastError = null;
      managedOllamaState.lastSuggestion = suggestion || null;
      return {
        ok: true,
        running: true,
        alreadyRunning: true,
        managedByServer: Boolean(managedOllamaState.child),
        pid: managedOllamaState.pid,
        targetUrl,
        binaryFound: true,
        binaryVersion: managedOllamaState.binaryVersion,
        version: existing.version ?? null,
        modelCount: existing.modelCount,
        code,
        suggestion
      };
    }

    const loopback = parseLoopbackOllamaHostPort(targetUrl);
    if (!loopback) {
      const msg = 'Ollama target is remote and cannot be started by the local server.';
      const suggestion = 'Avvia Ollama con OLLAMA_ORIGINS="*" sull’host remoto configurato o imposta http://localhost:11434.';
      managedOllamaState.lastCode = 'remote_host';
      managedOllamaState.lastError = msg;
      managedOllamaState.lastSuggestion = suggestion;
      return {
        ok: false,
        running: false,
        managedByServer: false,
        pid: null,
        targetUrl,
        binaryFound: managedOllamaState.binaryFound,
        binaryVersion: managedOllamaState.binaryVersion,
        code: 'remote_host',
        error: msg,
        suggestion
      };
    }

    const bin = await resolveOllamaBinary();
    if (!bin.found || !bin.cmd) {
      const msg = 'Eseguibile "ollama" non trovato nel sistema.';
      const suggestion =
        'Installa Ollama da https://ollama.com/download (poi scarica un modello es. "ollama pull llama3.2:1b") oppure usa la modalità Cloud / Simulatore.';
      managedOllamaState.lastCode = 'not_installed';
      managedOllamaState.lastError = msg;
      managedOllamaState.lastSuggestion = suggestion;
      return {
        ok: false,
        running: false,
        managedByServer: false,
        pid: null,
        targetUrl,
        binaryFound: false,
        binaryVersion: null,
        code: 'not_installed',
        error: msg,
        suggestion
      };
    }

    registerBridgeExitCleanup();

    if (managedOllamaState.child && !managedOllamaState.child.killed) {
      try {
        managedOllamaState.child.kill('SIGTERM');
      } catch {
        // ignore
      }
      managedOllamaState.child = null;
      managedOllamaState.pid = null;
    }

    managedOllamaState.stderrLines = [];
    managedOllamaState.lastError = null;
    managedOllamaState.lastSuggestion = null;
    managedOllamaState.lastCode = null;
    managedOllamaState.lastExitCode = null;

    let child: ChildProcess;
    try {
      child = spawn(bin.cmd, ['serve'], {
        cwd: process.cwd(),
        env: buildOllamaChildEnv(loopback.host, loopback.port),
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      });
    } catch (spawnErr) {
      const msg = spawnErr instanceof Error ? spawnErr.message : 'Impossibile avviare "ollama serve".';
      const suggestion = 'Verifica che Ollama sia installato correttamente ed esegui "OLLAMA_ORIGINS=* ollama serve" manualmente.';
      managedOllamaState.lastCode = 'start_failed';
      managedOllamaState.lastError = msg;
      managedOllamaState.lastSuggestion = suggestion;
      return {
        ok: false,
        running: false,
        managedByServer: false,
        pid: null,
        targetUrl,
        binaryFound: true,
        binaryVersion: bin.version ?? null,
        code: 'start_failed',
        error: msg,
        suggestion
      };
    }

    managedOllamaState.child = child;
    managedOllamaState.pid = child.pid ?? null;
    managedOllamaState.startedAt = new Date().toISOString();

    let exitedEarly = false;
    let spawnErrorMsg: string | null = null;

    const pushLog = (chunk: Buffer | string) => {
      const lines = String(chunk)
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length > 0) {
        managedOllamaState.stderrLines = [...managedOllamaState.stderrLines, ...lines].slice(-20);
      }
    };

    child.stdout?.on('data', pushLog);
    child.stderr?.on('data', pushLog);
    child.on('error', (err) => {
      spawnErrorMsg = err.message;
      exitedEarly = true;
      if (managedOllamaState.child === child) {
        managedOllamaState.child = null;
        managedOllamaState.pid = null;
      }
    });
    child.on('exit', (code) => {
      exitedEarly = true;
      managedOllamaState.lastExitCode = code;
      if (managedOllamaState.child === child) {
        managedOllamaState.child = null;
        managedOllamaState.pid = null;
      }
    });

    const deadline = Date.now() + 6_500;
    while (Date.now() < deadline) {
      const probed = await probeOllamaServer(targetUrl, 600);
      if (probed.reachable) {
        const noModels = probed.modelCount === 0;
        const code: OllamaBackendCode = noModels ? 'no_models' : 'ok';
        const suggestion = noModels
          ? 'Ollama avviato ma nessun modello presente: esegui "ollama pull llama3.2:1b".'
          : undefined;
        managedOllamaState.lastCode = code;
        managedOllamaState.lastError = null;
        managedOllamaState.lastSuggestion = suggestion || null;
        return {
          ok: true,
          running: true,
          started: true,
          managedByServer: true,
          pid: managedOllamaState.pid,
          targetUrl,
          binaryFound: true,
          binaryVersion: bin.version ?? null,
          version: probed.version ?? null,
          modelCount: probed.modelCount,
          code,
          suggestion
        };
      }
      if (exitedEarly) break;
      await new Promise((r) => setTimeout(r, 200));
    }

    const tail = managedOllamaState.stderrLines.slice(-4).join(' | ');
    const isPortInUse = /address already in use|bind|11434/i.test(tail);
    const code: OllamaBackendCode = isPortInUse ? 'port_in_use' : 'start_failed';
    const errMsg =
      spawnErrorMsg ||
      (tail ? `Ollama ha restituito un errore all'avvio: ${tail}` : 'Timeout in attesa che "ollama serve" risponda su /api/version.');
    const suggestion = isPortInUse
      ? 'La porta 11434 è già occupata da un’altra istanza di Ollama (probabilmente senza CORS). Chiudi Ollama dalla barra di sistema (System Tray) e riprova con "Avvia & Connetti Ollama".'
      : 'Controlla i permessi o esegui manualmente nel terminale: OLLAMA_ORIGINS="*" OLLAMA_MAX_QUEUE=1 ollama serve';
    managedOllamaState.lastCode = code;
    managedOllamaState.lastError = errMsg;
    managedOllamaState.lastSuggestion = suggestion;
    return {
      ok: false,
      running: false,
      managedByServer: Boolean(managedOllamaState.child),
      pid: managedOllamaState.pid,
      targetUrl,
      binaryFound: true,
      binaryVersion: bin.version ?? null,
      code,
      error: errMsg,
      suggestion
    };
  };

  managedOllamaState.startPromise = run().finally(() => {
    managedOllamaState.startPromise = null;
  });
  return managedOllamaState.startPromise;
}

function stopManagedOllama(): boolean {
  const child = managedOllamaState.child;
  if (!child) return false;
  try {
    child.kill('SIGTERM');
  } catch {
    // ignore
  }
  managedOllamaState.child = null;
  managedOllamaState.pid = null;
  return true;
}

type LlamaServerCode =
  | 'ok'
  | 'loading'
  | 'not_installed'
  | 'model_not_found'
  | 'invalid_params'
  | 'start_failed';

interface LlamaServerEnsureResult {
  ok: boolean;
  running: boolean;
  loading?: boolean;
  started?: boolean;
  alreadyRunning?: boolean;
  managedByServer: boolean;
  pid: number | null;
  targetUrl: string;
  model: string;
  activeModel?: string | null;
  port: number;
  ctxSize: number;
  ngl: number;
  code: LlamaServerCode;
  error?: string;
  suggestion?: string;
}

const managedLlamaServerState: {
  child: ChildProcess | null;
  pid: number | null;
  startedAt: string | null;
  model: string;
  port: number;
  ctxSize: number;
  ngl: number;
  lastCode: LlamaServerCode | null;
  lastError: string | null;
  lastSuggestion: string | null;
  lastExitCode: number | null;
  stderrLines: string[];
  startPromise: Promise<LlamaServerEnsureResult> | null;
} = {
  child: null,
  pid: null,
  startedAt: null,
  model: 'qwen3.5:4b',
  port: 8081,
  ctxSize: 8192,
  ngl: 0,
  lastCode: null,
  lastError: null,
  lastSuggestion: null,
  lastExitCode: null,
  stderrLines: [],
  startPromise: null
};

const LLAMA_MODEL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;

function validateLlamaServerParams(raw: Record<string, unknown>): {
  ok: true;
  model: string;
  port: number;
  ctxSize: number;
  ngl: number;
} | { ok: false; error: string } {
  const modelRaw = typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : managedLlamaServerState.model || 'qwen3.5:4b';
  if (!LLAMA_MODEL_NAME_RE.test(modelRaw)) {
    return { ok: false, error: 'Nome modello non valido (ammessi lettere, numeri, ., _, :, /, -).' };
  }

  const portNum = raw.port === undefined || raw.port === null || raw.port === '' ? managedLlamaServerState.port || 8081 : Number(raw.port);
  if (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65535) {
    return { ok: false, error: 'Porta non valida (deve essere un intero tra 1024 e 65535).' };
  }

  const ctxNum = raw.ctxSize === undefined || raw.ctxSize === null || raw.ctxSize === '' ? managedLlamaServerState.ctxSize || 8192 : Number(raw.ctxSize);
  if (!Number.isInteger(ctxNum) || ctxNum < 512 || ctxNum > 32768) {
    return { ok: false, error: 'ctxSize non valido (deve essere tra 512 e 32768).' };
  }

  const nglNum = raw.ngl === undefined || raw.ngl === null || raw.ngl === '' ? managedLlamaServerState.ngl : Number(raw.ngl);
  if (!Number.isInteger(nglNum) || nglNum < 0 || nglNum > 999) {
    return { ok: false, error: 'ngl non valido (deve essere un intero tra 0 e 999).' };
  }

  return { ok: true, model: modelRaw, port: portNum, ctxSize: ctxNum, ngl: nglNum };
}

async function probeLlamaServerHealth(
  port: number,
  timeoutMs = 900
): Promise<{ reachable: boolean; loading: boolean; activeModel: string | null }> {
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const res = await fetch(`${baseUrl}/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (res.status === 503) {
      return { reachable: false, loading: true, activeModel: null };
    }
    if (!res.ok) {
      return { reachable: false, loading: false, activeModel: null };
    }
    let activeModel: string | null = null;
    try {
      const mRes = await fetch(`${baseUrl}/v1/models`, {
        method: 'GET',
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (mRes.ok) {
        const mJson = (await mRes.json()) as { data?: Array<{ id?: string }> };
        activeModel = typeof mJson?.data?.[0]?.id === 'string' ? mJson.data[0].id : null;
      }
    } catch {
      // optional model metadata
    }
    return { reachable: true, loading: false, activeModel };
  } catch {
    return { reachable: false, loading: false, activeModel: null };
  }
}

async function ensureLlamaServerRunning(rawParams: Record<string, unknown> = {}): Promise<LlamaServerEnsureResult> {
  if (managedLlamaServerState.startPromise) {
    return managedLlamaServerState.startPromise;
  }

  const validated = validateLlamaServerParams(rawParams);
  if (!validated.ok) {
    const port = managedLlamaServerState.port || 8081;
    return {
      ok: false,
      running: false,
      managedByServer: Boolean(managedLlamaServerState.child),
      pid: managedLlamaServerState.pid,
      targetUrl: `http://127.0.0.1:${port}`,
      model: managedLlamaServerState.model,
      port,
      ctxSize: managedLlamaServerState.ctxSize,
      ngl: managedLlamaServerState.ngl,
      code: 'invalid_params',
      error: validated.error
    };
  }

  const { model, port, ctxSize, ngl } = validated;
  const targetUrl = `http://127.0.0.1:${port}`;

  const run = async (): Promise<LlamaServerEnsureResult> => {
    const existing = await probeLlamaServerHealth(port, 900);
    if (existing.reachable) {
      managedLlamaServerState.port = port;
      managedLlamaServerState.lastCode = 'ok';
      managedLlamaServerState.lastError = null;
      managedLlamaServerState.lastSuggestion = null;
      return {
        ok: true,
        running: true,
        alreadyRunning: true,
        managedByServer: Boolean(managedLlamaServerState.child),
        pid: managedLlamaServerState.pid,
        targetUrl,
        model: existing.activeModel || model,
        activeModel: existing.activeModel,
        port,
        ctxSize,
        ngl,
        code: 'ok'
      };
    }

    const cwdRoot = path.resolve(process.cwd());
    const scriptPath = path.resolve(cwdRoot, 'scripts', 'start_llama_server.py');
    if (!scriptPath.startsWith(cwdRoot + path.sep) || !fsSync.existsSync(scriptPath)) {
      const msg = 'Script scripts/start_llama_server.py non trovato nel workspace.';
      managedLlamaServerState.lastCode = 'start_failed';
      managedLlamaServerState.lastError = msg;
      return {
        ok: false,
        running: false,
        managedByServer: false,
        pid: null,
        targetUrl,
        model,
        port,
        ctxSize,
        ngl,
        code: 'start_failed',
        error: msg
      };
    }

    registerBridgeExitCleanup();

    // Stop any previous managed llama-server instance before starting with new parameters
    if (managedLlamaServerState.child && !managedLlamaServerState.child.killed) {
      terminateProcessTree(managedLlamaServerState.pid, managedLlamaServerState.child);
      managedLlamaServerState.child = null;
      managedLlamaServerState.pid = null;
      await new Promise((r) => setTimeout(r, 350));
    }

    const py = await resolvePythonCommand();
    managedLlamaServerState.model = model;
    managedLlamaServerState.port = port;
    managedLlamaServerState.ctxSize = ctxSize;
    managedLlamaServerState.ngl = ngl;
    managedLlamaServerState.stderrLines = [];
    managedLlamaServerState.lastError = null;
    managedLlamaServerState.lastSuggestion = null;
    managedLlamaServerState.lastExitCode = null;

    const spawnArgs = [
      ...py.prefixArgs,
      scriptPath,
      '--model',
      model,
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '--ctx-size',
      String(ctxSize),
      '--ngl',
      String(ngl),
      '--reasoning-budget',
      '0'
    ];

    const llamaEnvExtra: Record<string, string> = {};
    for (const key of [
      'HOME',
      'USERPROFILE',
      'HOMEDRIVE',
      'HOMEPATH',
      'LOCALAPPDATA',
      'APPDATA',
      'ProgramFiles',
      'ProgramFiles(x86)',
      'ProgramData',
      'LLAMA_SERVER_BIN',
      'OLLAMA_MODELS',
      'OLLAMA_HOST'
    ]) {
      const val = process.env[key];
      if (val) llamaEnvExtra[key] = val;
    }

    let child: ChildProcess;
    try {
      child = spawn(py.cmd, spawnArgs, {
        cwd: cwdRoot,
        env: buildPythonChildEnv(llamaEnvExtra),
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      });
    } catch (spawnErr) {
      const msg = spawnErr instanceof Error ? spawnErr.message : 'Impossibile avviare start_llama_server.py.';
      managedLlamaServerState.lastCode = 'start_failed';
      managedLlamaServerState.lastError = msg;
      return {
        ok: false,
        running: false,
        managedByServer: false,
        pid: null,
        targetUrl,
        model,
        port,
        ctxSize,
        ngl,
        code: 'start_failed',
        error: msg
      };
    }

    managedLlamaServerState.child = child;
    managedLlamaServerState.pid = child.pid ?? null;
    managedLlamaServerState.startedAt = new Date().toISOString();

    let exitedEarly = false;
    let spawnErrorMsg: string | null = null;

    const pushLog = (chunk: Buffer | string) => {
      const lines = String(chunk)
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length > 0) {
        managedLlamaServerState.stderrLines = [...managedLlamaServerState.stderrLines, ...lines].slice(-25);
      }
    };

    child.stdout?.on('data', pushLog);
    child.stderr?.on('data', pushLog);
    child.on('error', (err) => {
      spawnErrorMsg = err.message;
      exitedEarly = true;
      if (managedLlamaServerState.child === child) {
        managedLlamaServerState.child = null;
        managedLlamaServerState.pid = null;
      }
    });
    child.on('exit', (code) => {
      exitedEarly = true;
      managedLlamaServerState.lastExitCode = code;
      if (managedLlamaServerState.child === child) {
        managedLlamaServerState.child = null;
        managedLlamaServerState.pid = null;
      }
    });

    // Wait up to 22 seconds for GGUF load and /health === 200
    const deadline = Date.now() + 22_000;
    let lastLoading = false;
    while (Date.now() < deadline) {
      const probe = await probeLlamaServerHealth(port, 700);
      if (probe.reachable) {
        managedLlamaServerState.lastCode = 'ok';
        managedLlamaServerState.lastError = null;
        managedLlamaServerState.lastSuggestion = null;
        return {
          ok: true,
          running: true,
          started: true,
          managedByServer: true,
          pid: managedLlamaServerState.pid,
          targetUrl,
          model,
          activeModel: probe.activeModel || model,
          port,
          ctxSize,
          ngl,
          code: 'ok'
        };
      }
      lastLoading = probe.loading;
      if (exitedEarly) break;
      await new Promise((r) => setTimeout(r, 350));
    }

    if (!exitedEarly && lastLoading && managedLlamaServerState.child) {
      managedLlamaServerState.lastCode = 'loading';
      managedLlamaServerState.lastError = null;
      managedLlamaServerState.lastSuggestion =
        'Il modello GGUF è ancora in caricamento in memoria: attendi qualche secondo e premi "Aggiorna stato".';
      return {
        ok: true,
        running: false,
        loading: true,
        started: true,
        managedByServer: true,
        pid: managedLlamaServerState.pid,
        targetUrl,
        model,
        port,
        ctxSize,
        ngl,
        code: 'loading',
        suggestion: managedLlamaServerState.lastSuggestion
      };
    }

    const joinedLogs = managedLlamaServerState.stderrLines.join('\n');
    const binaryMissing = /Impossibile trovare 'llama-server'/i.test(joinedLogs);
    const ggufMissing = /Impossibile trovare il file \.gguf/i.test(joinedLogs);
    const code: LlamaServerCode = binaryMissing
      ? 'not_installed'
      : ggufMissing
        ? 'model_not_found'
        : 'start_failed';

    const tail = managedLlamaServerState.stderrLines.slice(-4).join(' | ');
    const errMsg = binaryMissing
      ? "Eseguibile 'llama-server' non trovato su questa macchina."
      : ggufMissing
        ? `Modello '${model}' non trovato in Ollama (.gguf mancante).`
        : spawnErrorMsg || (tail ? `Avvio llama-server fallito: ${tail}` : 'Timeout in attesa di llama-server /health.');

    const suggestion = binaryMissing
      ? process.platform === 'win32'
        ? 'Installa llama.cpp con "winget install ggml.llamacpp" (oppure imposta LLAMA_SERVER_BIN) e riprova.'
        : process.platform === 'darwin'
          ? 'Installa llama.cpp con "brew install llama.cpp" (oppure imposta LLAMA_SERVER_BIN) e riprova.'
          : 'Installa o compila llama.cpp nel PATH (oppure imposta LLAMA_SERVER_BIN) e riprova.'
      : ggufMissing
        ? `Scarica prima il modello con "ollama pull ${model}" oppure seleziona un modello Ollama già installato.`
        : `Verifica nel terminale con: python scripts/start_llama_server.py --model ${model} --port ${port} --dry-run`;

    managedLlamaServerState.lastCode = code;
    managedLlamaServerState.lastError = errMsg;
    managedLlamaServerState.lastSuggestion = suggestion;

    return {
      ok: false,
      running: false,
      managedByServer: Boolean(managedLlamaServerState.child),
      pid: managedLlamaServerState.pid,
      targetUrl,
      model,
      port,
      ctxSize,
      ngl,
      code,
      error: errMsg,
      suggestion
    };
  };

  managedLlamaServerState.startPromise = run().finally(() => {
    managedLlamaServerState.startPromise = null;
  });
  return managedLlamaServerState.startPromise;
}

function terminateProcessTree(pid: number | null | undefined, child?: ChildProcess | null, force = false): boolean {
  let attempted = false;
  const safePid = typeof pid === 'number' && Number.isInteger(pid) && pid > 0 ? pid : null;

  if (process.platform === 'win32' && safePid !== null) {
    try {
      const res = spawnSync('taskkill', ['/PID', String(safePid), '/T', '/F'], {
        windowsHide: true,
        shell: false,
        timeout: 5000
      });
      if (res.status === 0) attempted = true;
    } catch {
      // fallback to child.kill below
    }
  } else if (safePid !== null) {
    try {
      process.kill(safePid, force ? 'SIGKILL' : 'SIGTERM');
      attempted = true;
    } catch {
      // process may already have exited
    }
  }

  if (child && !child.killed) {
    try {
      child.kill(force ? 'SIGKILL' : 'SIGTERM');
      attempted = true;
    } catch {
      // ignore
    }
  }

  return attempted;
}

function findLlamaServerListeningPids(port: number): number[] {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return [];
  const pids = new Set<number>();

  if (process.platform === 'win32') {
    try {
      const netstat = spawnSync('netstat', ['-ano', '-p', 'TCP'], {
        encoding: 'utf8',
        windowsHide: true,
        shell: false,
        timeout: 4000
      });
      if (netstat.status === 0 && typeof netstat.stdout === 'string') {
        const portSuffix = `:${port}`;
        const candidatePids = new Set<number>();
        for (const rawLine of netstat.stdout.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line.startsWith('TCP')) continue;
          const parts = line.split(/\s+/);
          if (parts.length < 5) continue;
          const localAddr = parts[1] || '';
          const state = (parts[3] || '').toUpperCase();
          const pidVal = Number(parts[4]);
          if (state !== 'LISTENING' || !Number.isInteger(pidVal) || pidVal <= 0) continue;
          const isTargetAddr =
            localAddr === `127.0.0.1${portSuffix}` ||
            localAddr === `0.0.0.0${portSuffix}` ||
            localAddr === `[::1]${portSuffix}` ||
            localAddr === `[::]${portSuffix}`;
          if (isTargetAddr) {
            candidatePids.add(pidVal);
          }
        }

        for (const pid of candidatePids) {
          const tasklist = spawnSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], {
            encoding: 'utf8',
            windowsHide: true,
            shell: false,
            timeout: 4000
          });
          if (tasklist.status === 0 && typeof tasklist.stdout === 'string') {
            const firstLine = tasklist.stdout.trim().split(/\r?\n/)[0] || '';
            const imageMatch = firstLine.match(/^"([^"]+)"/);
            const imageName = (imageMatch ? imageMatch[1] : '').trim();
            if (/^llama-server(\.exe)?$/i.test(imageName)) {
              pids.add(pid);
            }
          }
        }
      }
    } catch {
      // ignore discovery errors
    }
    return Array.from(pids);
  }

  // POSIX (Linux / macOS)
  try {
    const lsof = spawnSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-F', 'pc'], {
      encoding: 'utf8',
      shell: false,
      timeout: 4000
    });
    if (lsof.status === 0 && typeof lsof.stdout === 'string') {
      let currentPid: number | null = null;
      for (const rawLine of lsof.stdout.split(/\r?\n/)) {
        if (rawLine.startsWith('p')) {
          const parsed = Number(rawLine.slice(1).trim());
          currentPid = Number.isInteger(parsed) && parsed > 0 ? parsed : null;
        } else if (rawLine.startsWith('c') && currentPid !== null) {
          const cmdName = rawLine.slice(1).trim();
          if (/^llama-server/i.test(cmdName)) {
            pids.add(currentPid);
          }
        }
      }
      if (pids.size > 0) return Array.from(pids);
    }
  } catch {
    // fallback to ss on Linux
  }

  if (process.platform === 'linux') {
    try {
      const ss = spawnSync('ss', ['-ltnp'], {
        encoding: 'utf8',
        shell: false,
        timeout: 4000
      });
      if (ss.status === 0 && typeof ss.stdout === 'string') {
        const portRe = new RegExp(`(?:127\\.0\\.0\\.1|0\\.0\\.0\\.0|\\[::1\\]|\\[::\\]|\\*):${port}(?:\\s|$)`);
        for (const line of ss.stdout.split(/\r?\n/)) {
          if (!portRe.test(line)) continue;
          const matches = line.matchAll(/"([^"]+)",pid=(\d+)/g);
          for (const m of matches) {
            const cmdName = m[1] || '';
            const pidVal = Number(m[2]);
            if (/^llama-server/i.test(cmdName) && Number.isInteger(pidVal) && pidVal > 0) {
              pids.add(pidVal);
            }
          }
        }
      }
    } catch {
      // ignore
    }
  }

  return Array.from(pids);
}

async function stopManagedLlamaServer(requestedPort?: number): Promise<{
  ok: boolean;
  stopped: boolean;
  running: boolean;
  port: number;
  error?: string;
}> {
  const safePort =
    typeof requestedPort === 'number' && Number.isInteger(requestedPort) && requestedPort >= 1024 && requestedPort <= 65535
      ? requestedPort
      : managedLlamaServerState.port || 8081;

  let anyTerminated = false;

  const child = managedLlamaServerState.child;
  const managedPid = managedLlamaServerState.pid ?? child?.pid ?? null;
  if (child || managedPid !== null) {
    if (terminateProcessTree(managedPid, child, false)) {
      anyTerminated = true;
    }
    managedLlamaServerState.child = null;
    managedLlamaServerState.pid = null;
    managedLlamaServerState.lastCode = null;
    managedLlamaServerState.lastError = null;
    managedLlamaServerState.lastSuggestion = null;
    await new Promise((r) => setTimeout(r, 250));
  }

  // Also terminate any verified llama-server process still bound to safePort (e.g. external launch or orphaned child)
  let listeningPids = findLlamaServerListeningPids(safePort);
  for (const pid of listeningPids) {
    if (terminateProcessTree(pid, null, false)) {
      anyTerminated = true;
    }
  }

  // Wait up to ~2.5s for port to become unreachable; escalate to SIGKILL on POSIX if still alive
  const deadline = Date.now() + 2500;
  let escalated = false;
  let probe = await probeLlamaServerHealth(safePort, 450);
  while ((probe.reachable || probe.loading) && Date.now() < deadline) {
    if (!escalated && process.platform !== 'win32' && Date.now() > deadline - 1200) {
      escalated = true;
      listeningPids = findLlamaServerListeningPids(safePort);
      for (const pid of listeningPids) {
        terminateProcessTree(pid, null, true);
      }
    }
    await new Promise((r) => setTimeout(r, 250));
    probe = await probeLlamaServerHealth(safePort, 450);
  }

  const stillRunning = probe.reachable || probe.loading;
  if (stillRunning) {
    return {
      ok: false,
      stopped: false,
      running: true,
      port: safePort,
      error: `Impossibile arrestare automaticamente llama-server sulla porta ${safePort}. Chiudilo dal terminale o dal Task Manager.`
    };
  }

  return {
    ok: true,
    stopped: anyTerminated || !stillRunning,
    running: false,
    port: safePort
  };
}

function readDotEnvOverrides(): Record<string, string> {
  const result: Record<string, string> = {};
  try {
    const envPath = path.resolve(process.cwd(), '.env');
    if (!fsSync.existsSync(envPath)) return result;
    const raw = fsSync.readFileSync(envPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      let val = trimmed.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1).trim();
      }
      if (val.length > 0) {
        result[key] = val;
      }
    }
  } catch {
    // Ignore unreadable .env file; rely on process.env
  }
  return result;
}

function getEffectiveEnvValue(varName: string, dotEnvCache?: Record<string, string>): string | undefined {
  const procVal = process.env[varName];
  if (typeof procVal === 'string' && procVal.trim().length > 0) {
    return procVal.trim();
  }
  const map = dotEnvCache ?? readDotEnvOverrides();
  const dotVal = map[varName];
  return typeof dotVal === 'string' && dotVal.trim().length > 0 ? dotVal.trim() : undefined;
}

function resolveValidatedCloudModel(spec: ProviderSpec, requestedModel: unknown): string {
  const raw = typeof requestedModel === 'string' ? requestedModel.trim() : '';
  if (!raw) return spec.defaultModel;
  if (spec.models.includes(raw)) return raw;
  if (spec.allowCustomModels && /^[A-Za-z0-9._:/-]{1,160}$/.test(raw)) {
    return raw;
  }
  return spec.defaultModel;
}

function getProviderConfig(
  spec: ProviderSpec,
  dotEnvCache?: Record<string, string>
): { configured: boolean; apiKey: string | null; endpointUrl: string | null } {
  if (spec.capability === 'video_impacts') {
    return { configured: true, apiKey: null, endpointUrl: null };
  }
  const apiKey = getEffectiveEnvValue(spec.envVar, dotEnvCache) ?? null;
  if (!spec.endpointEnvVar) {
    return { configured: Boolean(apiKey), apiKey, endpointUrl: null };
  }
  const requireHttps = spec.id === 'azure_openai';
  const endpointUrl = validateServerEndpointUrl(getEffectiveEnvValue(spec.endpointEnvVar, dotEnvCache), requireHttps);
  return {
    configured: Boolean(apiKey && endpointUrl),
    apiKey,
    endpointUrl
  };
}

function jsonToCanonicalCsv(payload: Record<string, unknown>): string {
  const headers = [
    'algorithm_version',
    'baseline_protocol_version',
    'validator_version',
    'ground_truth_source',
    'energy_calculation_method',
    'report_kind',
    'file_id',
    'run_id',
    'wall_time_utc',
    'model',
    'target',
    'quantization',
    'hardware',
    'source_mode',
    'domain',
    'raw_status',
    'quality_verdict',
    'snr',
    'drift_percent',
    'cv_percent',
    'prompt_tokens',
    'completion_tokens',
    'total_tokens',
    'duration_s',
    'tokens_per_sec',
    'avg_power_w',
    'gross_energy_j',
    'incremental_energy_j_signed',
    'edp_j_s',
    'ed2p_j_s2',
    'cloud_c5_modelled_j',
    'network_energy_j',
    'isolated_judge_energy_j',
    'lexical_overlap_score',
    'lexical_overlap_method',
    'is_correct',
    'ecpc_gross_j',
    'ecpc_incremental_j',
    'energy_per_output_token_correct_responses_j',
    'cost',
    'co2_grams',
    'joules_per_total_token',
    'joules_per_output_token',
    'gross_uncertainty_semantics',
    'gross_uncertainty_qualified_for_gum',
    'incremental_standard_uncertainty_j',
    'incremental_conservative_bound_j',
    'partial_baseline_conservative_bound_j',
    'cold_load_energy_j',
    'warm_up_energy_j',
    'prefill_energy_j',
    'decode_energy_j',
    'teardown_energy_j',
    'prefill_j_per_input_token',
    'decode_j_per_output_token',
    'lifecycle_overhead_j',
    'marginal_inference_energy_j',
    'phase_conservation_verified',
    'phase_conservation_residual_j',
    'network_profile_id',
    'network_source_doi',
    'network_model_family',
    'network_temporal_status',
    'network_baseload_energy_j',
    'network_dynamic_energy_j'
  ];

  const escapeCsv = (val: unknown): string => {
    if (val === null || val === undefined) return '';
    const str = String(val);
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const runs: Record<string, unknown>[] = [];
  if (Array.isArray(payload.runs)) {
    for (const r of payload.runs) {
      if (r && typeof r === 'object') runs.push(r as Record<string, unknown>);
    }
  } else if (Array.isArray(payload.candidates)) {
    for (const c of payload.candidates) {
      if (c && typeof c === 'object') runs.push(c as Record<string, unknown>);
    }
  } else {
    runs.push(payload);
  }

  const lines = [headers.join(',')];
  for (const r of runs) {
    const hw = (r.hardware && typeof r.hardware === 'object' ? (r.hardware as Record<string, unknown>).name : r.hardware) ?? '';
    const gross = (r.grossEnergy && typeof r.grossEnergy === 'object' ? (r.grossEnergy as Record<string, unknown>) : null);
    const inc = (r.incrementalEnergy && typeof r.incrementalEnergy === 'object' ? (r.incrementalEnergy as Record<string, unknown>) : null);
    const cloud = (r.cloudModelledEnergy && typeof r.cloudModelledEnergy === 'object' ? (r.cloudModelledEnergy as Record<string, unknown>) : null);
    const net = (r.networkEnergy && typeof r.networkEnergy === 'object' ? (r.networkEnergy as Record<string, unknown>) : null);
    const evalObj = (r.evaluation && typeof r.evaluation === 'object' ? (r.evaluation as Record<string, unknown>) : null);
    const qm = (r.qualityMetrics && typeof r.qualityMetrics === 'object' ? (r.qualityMetrics as Record<string, unknown>) : null);
    const durationMs = typeof r.totalDurationMs === 'number' ? r.totalDurationMs : 0;

    const durationS = durationMs > 0 ? durationMs / 1000 : null;
    const grossJ =
      typeof r.totalJoules === 'number'
        ? r.totalJoules
        : typeof gross?.joules === 'number'
          ? gross.joules
          : typeof r.meanEnergyPerAttemptJ === 'number'
            ? r.meanEnergyPerAttemptJ
            : null;
    const edpJS =
      typeof r.edpJS === 'number'
        ? r.edpJS
        : grossJ !== null && durationS !== null
          ? Number((grossJ * durationS).toFixed(6))
          : '';
    const ed2pJS2 =
      typeof r.ed2pJS2 === 'number'
        ? r.ed2pJS2
        : grossJ !== null && durationS !== null
          ? Number((grossJ * durationS * durationS).toFixed(6))
          : '';

    const protocolObj = (r.protocolRecord && typeof r.protocolRecord === 'object' ? (r.protocolRecord as Record<string, unknown>) : null);
    const totalTokNum = typeof r.totalTokens === 'number' && r.totalTokens > 0 ? r.totalTokens : null;
    const outTokNum = typeof r.completionTokens === 'number' && r.completionTokens > 0 ? r.completionTokens : null;
    const jPerTotalTok =
      typeof r.joulesPerTotalToken === 'number'
        ? r.joulesPerTotalToken
        : grossJ !== null && totalTokNum !== null
          ? Number((grossJ / totalTokNum).toFixed(9))
          : '';
    const jPerOutTok =
      typeof r.joulesPerOutputToken === 'number'
        ? r.joulesPerOutputToken
        : grossJ !== null && outTokNum !== null
          ? Number((grossJ / outTokNum).toFixed(9))
          : '';
    const netProf = (net?.networkProfile && typeof net.networkProfile === 'object'
      ? (net.networkProfile as Record<string, unknown>)
      : null);

    const pb =
      (r.phaseBreakdown && typeof r.phaseBreakdown === 'object'
        ? (r.phaseBreakdown as Record<string, unknown>)
        : r.phase_breakdown && typeof r.phase_breakdown === 'object'
          ? (r.phase_breakdown as Record<string, unknown>)
          : null);
    const pbVal = (camel: string, snake: string): unknown => {
      if (pb && pb[camel] !== undefined && pb[camel] !== null) return pb[camel];
      if (pb && pb[snake] !== undefined && pb[snake] !== null) return pb[snake];
      if (r[snake] !== undefined && r[snake] !== null) return r[snake];
      return '';
    };
    const pbConsVerified = pbVal('conservationVerified', 'conservation_verified');

    const row = [
      payload.algorithmVersion ?? 'casualwatt-core/4.1.0',
      payload.baselineProtocolVersion ?? protocolObj?.baselineProtocol ?? 'baseline-v2',
      payload.validatorVersion ?? 'deterministic-validator/4.1.0',
      payload.groundTruthSource ?? evalObj?.scorerId ?? 'unverified',
      payload.energyCalculationMethod ?? gross?.method ?? 'unspecified',
      payload.reportKind ?? r.reportKind ?? 'single_run',
      payload.fileId ?? r.fileId ?? '',
      r.runId ?? r.id ?? '',
      r.wallTimeUtc ?? payload.savedAtUtc ?? '',
      r.modelName ?? r.label ?? '',
      r.executionTarget ?? 'local_ollama',
      r.quantization ?? '',
      hw,
      r.sourceMode ?? '',
      gross?.domain ?? r.domain ?? '',
      r.rawStatus ?? r.qualityStatus ?? '',
      r.qualityBadge ?? r.quality_verdict ?? '',
      qm?.snr ?? '',
      qm?.driftPercent ?? '',
      qm?.cvPercent ?? '',
      r.promptTokens ?? '',
      r.completionTokens ?? '',
      r.totalTokens ?? '',
      durationS !== null ? durationS.toFixed(3) : '',
      r.tokensPerSecond ?? '',
      r.avgPowerWatts ?? '',
      grossJ ?? '',
      r.incrementalJoules ?? inc?.joules ?? '',
      edpJS,
      ed2pJS2,
      cloud?.joules ?? r.cloudModelledJPerAttempt ?? '',
      net?.joules ?? '',
      evalObj?.judgeEnergyJ ?? '',
      evalObj?.lexicalOverlapScore ?? evalObj?.semanticSimilarityScore ?? '',
      evalObj?.lexicalOverlapMethod ?? '',
      evalObj?.isCorrect ?? '',
      evalObj?.ecpcGrossJ ?? evalObj?.ecpcJ ?? r.ecpcGrossJ ?? r.energyPerCorrectJ ?? '',
      evalObj?.ecpcIncrementalJ ?? r.ecpcIncrementalJ ?? '',
      evalObj?.energyPerOutputTokenCorrectResponsesJ ?? evalObj?.epclJPerToken ?? r.energyPerOutputTokenCorrectResponsesJ ?? r.epclJPerToken ?? '',
      r.cost ?? '',
      r.co2Grams ?? '',
      jPerTotalTok,
      jPerOutTok,
      gross?.uncertaintySemantics ?? '',
      gross?.qualifiedForGum !== undefined ? String(gross.qualifiedForGum) : '',
      inc?.standardUncertaintyJ ?? '',
      inc?.conservativeBoundJ ?? '',
      inc?.partialBaselineConservativeBoundJ ?? '',
      pbVal('coldLoadEnergyJ', 'cold_load_energy_j'),
      pbVal('warmUpEnergyJ', 'warm_up_energy_j'),
      pbVal('prefillEnergyJ', 'prefill_energy_j'),
      pbVal('decodeEnergyJ', 'decode_energy_j'),
      pbVal('teardownEnergyJ', 'teardown_energy_j'),
      pbVal('prefillJPerInputToken', 'prefill_j_per_input_token'),
      pbVal('decodeJPerOutputToken', 'decode_j_per_output_token'),
      pbVal('lifecycleOverheadJ', 'lifecycle_overhead_j'),
      pbVal('marginalInferenceEnergyJ', 'marginal_inference_energy_j'),
      pbConsVerified !== '' ? String(pbConsVerified) : '',
      pbVal('conservationResidualJ', 'conservation_residual_j'),
      netProf?.profileId ?? 'disabled',
      netProf?.doi ?? '',
      netProf?.modelFamily ?? (net ? 'volume_based' : 'none'),
      netProf?.temporalStatus ?? (net ? 'user_supplied' : 'default_disabled'),
      netProf?.baseloadEnergyJ ?? '',
      netProf?.dynamicEnergyJ ?? ''
    ];
    lines.push(row.map(escapeCsv).join(','));
  }

  return lines.join('\n') + '\n';
}

interface ServerCloudTiming {
  ttftE2eMs: number | null;
  networkHeadersWaitMs: number | null;
  decodeDurationMs: number | null;
  totalLatencyMs: number;
  decodeTpsStream: number | null;
  tpsBasis: 'inter_token_stream' | 'e2e_non_streaming';
  providerProcessingTimeMs: number | null;
  isStreaming: boolean;
}

interface ServerHttpByteAttribution {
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

function measureHttpHeaderAndWireMetrics(params: {
  requestHeaders: Record<string, string>;
  responseHeaders: Headers | null;
  requestPayloadBytes: number;
  responsePayloadBytes: number;
  sseFramingBytes: number;
  durationMs: number;
  isStreaming: boolean;
  isSdkFallback?: boolean;
}): { attribution: ServerHttpByteAttribution; providerProcessingTimeMs: number | null } {
  const {
    requestHeaders,
    responseHeaders,
    requestPayloadBytes,
    responsePayloadBytes,
    sseFramingBytes,
    durationMs,
    isStreaming,
    isSdkFallback = false
  } = params;

  const networkTransferDurationS = Number((Math.max(1, durationMs) / 1000).toFixed(6));

  if (isSdkFallback || !responseHeaders) {
    return {
      attribution: {
        uncompressedHttpPayloadBytes: requestPayloadBytes + responsePayloadBytes,
        requestPayloadBytes,
        responsePayloadBytes,
        compressedWireBytes: null,
        headerBytes: null,
        sseFramingBytes,
        networkTransferDurationS,
        contentEncoding: null,
        byteAttributionScope: 'sdk_payload_approximation'
      },
      providerProcessingTimeMs: null
    };
  }

  let outboundHeaderBytes = 0;
  for (const [k, v] of Object.entries(requestHeaders)) {
    outboundHeaderBytes += Buffer.byteLength(`${k}: ${v}\r\n`, 'utf8');
  }
  let inboundHeaderBytes = 0;
  responseHeaders.forEach((value, key) => {
    inboundHeaderBytes += Buffer.byteLength(`${key}: ${value}\r\n`, 'utf8');
  });

  const contentEncodingRaw = responseHeaders.get('content-encoding');
  const contentEncoding = contentEncodingRaw ? contentEncodingRaw.trim().toLowerCase() : null;
  const contentLengthRaw = responseHeaders.get('content-length');
  const contentLengthNum = contentLengthRaw ? Number(contentLengthRaw) : NaN;
  const hasExplicitWireLength = Number.isInteger(contentLengthNum) && contentLengthNum >= 0;

  let compressedWireBytes: number | null = null;
  if (!contentEncoding || contentEncoding === 'identity') {
    compressedWireBytes = responsePayloadBytes;
  } else if (hasExplicitWireLength) {
    compressedWireBytes = contentLengthNum;
  }

  let providerProcessingTimeMs: number | null = null;
  for (const headerName of ['openai-processing-ms', 'x-processing-ms', 'x-groq-processing-time', 'x-request-latency-ms']) {
    const rawVal = responseHeaders.get(headerName);
    if (rawVal !== null) {
      const parsed = Number(rawVal);
      if (Number.isFinite(parsed) && parsed >= 0) {
        providerProcessingTimeMs = Number(parsed.toFixed(2));
        break;
      }
    }
  }

  return {
    attribution: {
      uncompressedHttpPayloadBytes: requestPayloadBytes + responsePayloadBytes,
      requestPayloadBytes,
      responsePayloadBytes,
      compressedWireBytes,
      headerBytes: outboundHeaderBytes + inboundHeaderBytes,
      sseFramingBytes,
      networkTransferDurationS,
      contentEncoding,
      byteAttributionScope: isStreaming ? 'exact_http_body_stream_wire_measured' : 'exact_http_body_and_wire_measured'
    },
    providerProcessingTimeMs
  };
}

async function readFetchSseStream(
  res: globalThis.Response,
  onEvent: (eventType: string, dataStr: string) => void
): Promise<{ rawResponseBytes: number }> {
  if (!res.body) {
    throw new Error('Upstream streaming response has an empty body.');
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let rawResponseBytes = 0;
  let currentEvent = 'message';
  let dataLines: string[] = [];

  const flushEvent = () => {
    if (dataLines.length > 0) {
      onEvent(currentEvent, dataLines.join('\n'));
      dataLines = [];
    }
    currentEvent = 'message';
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      rawResponseBytes += value.byteLength;
      buffer += decoder.decode(value, { stream: true });
    }
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (line === '') {
        flushEvent();
      } else if (line.startsWith('event:')) {
        currentEvent = line.slice(6).trim() || 'message';
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
  }
  const tail = decoder.decode();
  if (tail) buffer += tail;
  if (buffer.length > 0) {
    for (const line of buffer.split(/\r?\n/)) {
      if (line === '') {
        flushEvent();
      } else if (line.startsWith('event:')) {
        currentEvent = line.slice(6).trim() || 'message';
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
  }
  flushEvent();
  return { rawResponseBytes };
}

async function callCloudUpstream(params: {
  provider: Exclude<CloudProviderId, 'bytedance' | 'kling_ai' | 'runway'>;
  model: string;
  prompt: string;
  maxOutputTokens: number;
  temperature: number;
  apiKey: string;
  endpointUrl: string | null;
}) {
  const { provider, model, prompt, maxOutputTokens, temperature, apiKey, endpointUrl } = params;
  const startedAt = performance.now();

  if (provider === 'gemini') {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
    });
    const response = await ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        maxOutputTokens,
        temperature
      }
    });
    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
    const text = typeof response.text === 'string' ? response.text : '';
    const usage = response.usageMetadata;
    const promptTokens = typeof usage?.promptTokenCount === 'number' ? usage.promptTokenCount : estimateTokensFallback(prompt);
    const completionTokens = typeof usage?.candidatesTokenCount === 'number' ? usage.candidatesTokenCount : estimateTokensFallback(text);
    const requestPayloadBytes = Buffer.byteLength(prompt, 'utf8');
    const responsePayloadBytes = Buffer.byteLength(text, 'utf8');
    const { attribution } = measureHttpHeaderAndWireMetrics({
      requestHeaders: {},
      responseHeaders: null,
      requestPayloadBytes,
      responsePayloadBytes,
      sseFramingBytes: 0,
      durationMs: latencyMs,
      isStreaming: false,
      isSdkFallback: true
    });
    return {
      text,
      promptTokens,
      completionTokens,
      latencyMs,
      requestBytes: requestPayloadBytes,
      responseBytes: responsePayloadBytes,
      resolvedModel: model,
      timing: {
        ttftE2eMs: null,
        networkHeadersWaitMs: null,
        decodeDurationMs: null,
        totalLatencyMs: latencyMs,
        decodeTpsStream: null,
        tpsBasis: 'e2e_non_streaming' as const,
        providerProcessingTimeMs: null,
        isStreaming: false
      } satisfies ServerCloudTiming,
      httpByteAttribution: attribution
    };
  }

  if (provider === 'anthropic') {
    const bodyObj = {
      model,
      max_tokens: maxOutputTokens,
      temperature,
      messages: [{ role: 'user', content: prompt }]
    };
    const bodyJson = JSON.stringify(bodyObj);
    const reqHeaders = {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01'
    };
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: AbortSignal.timeout(30_000),
      headers: reqHeaders,
      body: bodyJson
    });
    const networkHeadersWaitMs = Math.max(1, Math.round(performance.now() - startedAt));
    const rawText = await res.text();
    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
    if (!res.ok) {
      throw new Error(`Anthropic upstream HTTP ${res.status}`);
    }
    const parsed = JSON.parse(rawText) as {
      content?: Array<{ type?: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const text = (parsed.content || [])
      .filter((c) => c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text)
      .join('');
    const requestPayloadBytes = Buffer.byteLength(bodyJson, 'utf8');
    const responsePayloadBytes = Buffer.byteLength(rawText, 'utf8');
    const { attribution, providerProcessingTimeMs } = measureHttpHeaderAndWireMetrics({
      requestHeaders: reqHeaders,
      responseHeaders: res.headers,
      requestPayloadBytes,
      responsePayloadBytes,
      sseFramingBytes: 0,
      durationMs: latencyMs,
      isStreaming: false
    });
    return {
      text,
      promptTokens: parsed.usage?.input_tokens ?? estimateTokensFallback(prompt),
      completionTokens: parsed.usage?.output_tokens ?? estimateTokensFallback(text),
      latencyMs,
      requestBytes: requestPayloadBytes,
      responseBytes: responsePayloadBytes,
      resolvedModel: model,
      timing: {
        ttftE2eMs: null,
        networkHeadersWaitMs,
        decodeDurationMs: null,
        totalLatencyMs: latencyMs,
        decodeTpsStream: null,
        tpsBasis: 'e2e_non_streaming' as const,
        providerProcessingTimeMs,
        isStreaming: false
      } satisfies ServerCloudTiming,
      httpByteAttribution: attribution
    };
  }

  if (provider === 'cohere') {
    const bodyObj = {
      model,
      max_tokens: maxOutputTokens,
      temperature,
      messages: [{ role: 'user', content: prompt }]
    };
    const bodyJson = JSON.stringify(bodyObj);
    const reqHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    };
    const res = await fetch('https://api.cohere.com/v2/chat', {
      method: 'POST',
      signal: AbortSignal.timeout(30_000),
      headers: reqHeaders,
      body: bodyJson
    });
    const networkHeadersWaitMs = Math.max(1, Math.round(performance.now() - startedAt));
    const rawText = await res.text();
    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
    if (!res.ok) {
      throw new Error(`Cohere upstream HTTP ${res.status}`);
    }
    const parsed = JSON.parse(rawText) as {
      message?: { content?: Array<{ type?: string; text?: string }> };
      usage?: { tokens?: { input_tokens?: number; output_tokens?: number } };
    };
    const text = (parsed.message?.content || [])
      .filter((c) => c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text)
      .join('');
    const requestPayloadBytes = Buffer.byteLength(bodyJson, 'utf8');
    const responsePayloadBytes = Buffer.byteLength(rawText, 'utf8');
    const { attribution, providerProcessingTimeMs } = measureHttpHeaderAndWireMetrics({
      requestHeaders: reqHeaders,
      responseHeaders: res.headers,
      requestPayloadBytes,
      responsePayloadBytes,
      sseFramingBytes: 0,
      durationMs: latencyMs,
      isStreaming: false
    });
    return {
      text,
      promptTokens: parsed.usage?.tokens?.input_tokens ?? estimateTokensFallback(prompt),
      completionTokens: parsed.usage?.tokens?.output_tokens ?? estimateTokensFallback(text),
      latencyMs,
      requestBytes: requestPayloadBytes,
      responseBytes: responsePayloadBytes,
      resolvedModel: model,
      timing: {
        ttftE2eMs: null,
        networkHeadersWaitMs,
        decodeDurationMs: null,
        totalLatencyMs: latencyMs,
        decodeTpsStream: null,
        tpsBasis: 'e2e_non_streaming' as const,
        providerProcessingTimeMs,
        isStreaming: false
      } satisfies ServerCloudTiming,
      httpByteAttribution: attribution
    };
  }

  if (provider === 'azure_openai') {
    if (!endpointUrl) {
      throw new Error('AZURE_OPENAI_ENDPOINT is missing or invalid.');
    }
    const apiVersion = (process.env.AZURE_OPENAI_API_VERSION || '2024-10-21').trim();
    const deployment = (process.env.AZURE_OPENAI_DEPLOYMENT || model).trim();
    const targetUrl = `${endpointUrl}/openai/deployments/${encodeURIComponent(deployment)}/chat/completions?api-version=${encodeURIComponent(apiVersion)}`;
    const bodyObj = {
      max_tokens: maxOutputTokens,
      temperature,
      messages: [{ role: 'user', content: prompt }]
    };
    const bodyJson = JSON.stringify(bodyObj);
    const reqHeaders = {
      'Content-Type': 'application/json',
      'api-key': apiKey
    };
    const res = await fetch(targetUrl, {
      method: 'POST',
      signal: AbortSignal.timeout(30_000),
      headers: reqHeaders,
      body: bodyJson
    });
    const networkHeadersWaitMs = Math.max(1, Math.round(performance.now() - startedAt));
    const rawText = await res.text();
    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
    if (!res.ok) {
      throw new Error(`Azure OpenAI upstream HTTP ${res.status}`);
    }
    const parsed = JSON.parse(rawText) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = parsed.choices?.[0]?.message?.content ?? '';
    const requestPayloadBytes = Buffer.byteLength(bodyJson, 'utf8');
    const responsePayloadBytes = Buffer.byteLength(rawText, 'utf8');
    const { attribution, providerProcessingTimeMs } = measureHttpHeaderAndWireMetrics({
      requestHeaders: reqHeaders,
      responseHeaders: res.headers,
      requestPayloadBytes,
      responsePayloadBytes,
      sseFramingBytes: 0,
      durationMs: latencyMs,
      isStreaming: false
    });
    return {
      text,
      promptTokens: parsed.usage?.prompt_tokens ?? estimateTokensFallback(prompt),
      completionTokens: parsed.usage?.completion_tokens ?? estimateTokensFallback(text),
      latencyMs,
      requestBytes: requestPayloadBytes,
      responseBytes: responsePayloadBytes,
      resolvedModel: deployment,
      timing: {
        ttftE2eMs: null,
        networkHeadersWaitMs,
        decodeDurationMs: null,
        totalLatencyMs: latencyMs,
        decodeTpsStream: null,
        tpsBasis: 'e2e_non_streaming' as const,
        providerProcessingTimeMs,
        isStreaming: false
      } satisfies ServerCloudTiming,
      httpByteAttribution: attribution
    };
  }

  const fixedEndpoints: Record<'openai' | 'mistral' | 'huggingface' | 'groq' | 'openrouter' | 'nvidia', string> = {
    openai: 'https://api.openai.com/v1/chat/completions',
    mistral: 'https://api.mistral.ai/v1/chat/completions',
    huggingface: 'https://router.huggingface.co/v1/chat/completions',
    groq: 'https://api.groq.com/openai/v1/chat/completions',
    openrouter: 'https://openrouter.ai/api/v1/chat/completions',
    nvidia: 'https://integrate.api.nvidia.com/v1/chat/completions'
  };

  let targetEndpoint: string;
  if (provider === 'litellm') {
    if (!endpointUrl) {
      throw new Error('LITELLM_BASE_URL is missing or invalid.');
    }
    targetEndpoint = endpointUrl.endsWith('/v1')
      ? `${endpointUrl}/chat/completions`
      : `${endpointUrl}/v1/chat/completions`;
  } else {
    targetEndpoint = fixedEndpoints[provider];
  }

  const extractUpstreamErrorDetail = (raw: string): string => {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return '';
    let detail = '';
    try {
      const parsedErr = JSON.parse(trimmed) as {
        error?: { message?: string; code?: string; type?: string } | string;
        message?: string;
        detail?: string;
      };
      if (typeof parsedErr.error === 'string') {
        detail = parsedErr.error;
      } else if (parsedErr.error && typeof parsedErr.error === 'object') {
        const msg = parsedErr.error.message || '';
        const code = parsedErr.error.code || parsedErr.error.type || '';
        detail = code && msg && !msg.includes(code) ? `[${code}] ${msg}` : msg || code;
      } else {
        detail = parsedErr.message || parsedErr.detail || '';
      }
    } catch {
      detail = trimmed;
    }
    return detail
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 220);
  };

  let effectiveModel = model;
  const effectiveMaxTokens =
    provider === 'nvidia' ? Math.max(maxOutputTokens, 4096) : maxOutputTokens;
  const makeBodyJson = (modelName: string) =>
    JSON.stringify({
      model: modelName,
      max_tokens: effectiveMaxTokens,
      temperature,
      messages: [{ role: 'user', content: prompt }]
    });

  let bodyJson = makeBodyJson(effectiveModel);
  const reqHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
    ...(provider === 'openrouter'
      ? { 'HTTP-Referer': 'https://casualwatt.local', 'X-Title': 'CasualWatt' }
      : {})
  };
  let res = await fetch(targetEndpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(120_000),
    headers: reqHeaders,
    body: bodyJson
  });
  let rawText = await res.text();

  // HuggingFace Inference Providers router occasionally requires an explicit routing suffix (e.g. :fastest)
  if (!res.ok && res.status === 400 && provider === 'huggingface' && !effectiveModel.includes(':')) {
    const retryModel = `${effectiveModel}:fastest`;
    const retryBodyJson = makeBodyJson(retryModel);
    const retryRes = await fetch(targetEndpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(120_000),
      headers: reqHeaders,
      body: retryBodyJson
    });
    const retryRawText = await retryRes.text();
    if (retryRes.ok) {
      res = retryRes;
      rawText = retryRawText;
      bodyJson = retryBodyJson;
      effectiveModel = retryModel;
    }
  }

  const networkHeadersWaitMs = Math.max(1, Math.round(performance.now() - startedAt));
  const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
  if (!res.ok) {
    const detail = extractUpstreamErrorDetail(rawText);
    throw new Error(
      detail ? `${provider} upstream HTTP ${res.status}: ${detail}` : `${provider} upstream HTTP ${res.status}`
    );
  }
  const parsed = JSON.parse(rawText) as {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const text = parsed.choices?.[0]?.message?.content ?? '';
  const requestPayloadBytes = Buffer.byteLength(bodyJson, 'utf8');
  const responsePayloadBytes = Buffer.byteLength(rawText, 'utf8');
  const { attribution, providerProcessingTimeMs } = measureHttpHeaderAndWireMetrics({
    requestHeaders: reqHeaders,
    responseHeaders: res.headers,
    requestPayloadBytes,
    responsePayloadBytes,
    sseFramingBytes: 0,
    durationMs: latencyMs,
    isStreaming: false
  });
  return {
    text,
    promptTokens: parsed.usage?.prompt_tokens ?? estimateTokensFallback(prompt),
    completionTokens: parsed.usage?.completion_tokens ?? estimateTokensFallback(text),
    latencyMs,
    requestBytes: requestPayloadBytes,
    responseBytes: responsePayloadBytes,
    resolvedModel: effectiveModel,
    timing: {
      ttftE2eMs: null,
      networkHeadersWaitMs,
      decodeDurationMs: null,
      totalLatencyMs: latencyMs,
      decodeTpsStream: null,
      tpsBasis: 'e2e_non_streaming' as const,
      providerProcessingTimeMs,
      isStreaming: false
    } satisfies ServerCloudTiming,
    httpByteAttribution: attribution
  };
}

async function streamCloudUpstream(params: {
  provider: Exclude<CloudProviderId, 'bytedance' | 'kling_ai' | 'runway'>;
  model: string;
  prompt: string;
  maxOutputTokens: number;
  temperature: number;
  apiKey: string;
  endpointUrl: string | null;
  onMeta?: (meta: { resolvedModel: string; networkHeadersWaitMs: number | null }) => void;
  onDelta: (deltaText: string, ttftE2eMs: number | null) => void;
}) {
  const { provider, model, prompt, maxOutputTokens, temperature, apiKey, endpointUrl, onMeta, onDelta } = params;
  const startedAt = performance.now();

  const buildTiming = (opts: {
    ttftE2eMs: number | null;
    networkHeadersWaitMs: number | null;
    totalLatencyMs: number;
    completionTokens: number;
    providerProcessingTimeMs: number | null;
  }): ServerCloudTiming => {
    const decodeDurationMs =
      opts.ttftE2eMs !== null ? Math.max(0, Math.round(opts.totalLatencyMs - opts.ttftE2eMs)) : null;
    const decodeTpsStream =
      decodeDurationMs !== null && decodeDurationMs > 0 && opts.completionTokens > 1
        ? Number(((opts.completionTokens - 1) / (decodeDurationMs / 1000)).toFixed(2))
        : null;
    return {
      ttftE2eMs: opts.ttftE2eMs,
      networkHeadersWaitMs: opts.networkHeadersWaitMs,
      decodeDurationMs,
      totalLatencyMs: opts.totalLatencyMs,
      decodeTpsStream,
      tpsBasis: opts.ttftE2eMs !== null ? 'inter_token_stream' : 'e2e_non_streaming',
      providerProcessingTimeMs: opts.providerProcessingTimeMs,
      isStreaming: true
    };
  };

  if (provider === 'gemini') {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
    });
    const streamResult = await ai.models.generateContentStream({
      model,
      contents: prompt,
      config: {
        maxOutputTokens,
        temperature
      }
    });
    onMeta?.({ resolvedModel: model, networkHeadersWaitMs: null });
    let text = '';
    let ttftE2eMs: number | null = null;
    let promptTokens = estimateTokensFallback(prompt);
    let completionTokens = 0;

    for await (const chunk of streamResult) {
      const chunkText = typeof chunk.text === 'string' ? chunk.text : '';
      if (chunkText) {
        if (ttftE2eMs === null) {
          ttftE2eMs = Math.max(1, Math.round(performance.now() - startedAt));
        }
        text += chunkText;
        onDelta(chunkText, ttftE2eMs);
      }
      if (chunk.usageMetadata) {
        if (typeof chunk.usageMetadata.promptTokenCount === 'number') {
          promptTokens = chunk.usageMetadata.promptTokenCount;
        }
        if (typeof chunk.usageMetadata.candidatesTokenCount === 'number') {
          completionTokens = chunk.usageMetadata.candidatesTokenCount;
        }
      }
    }
    const totalLatencyMs = Math.max(1, Math.round(performance.now() - startedAt));
    if (completionTokens <= 0) completionTokens = estimateTokensFallback(text);
    const requestPayloadBytes = Buffer.byteLength(prompt, 'utf8');
    const responsePayloadBytes = Buffer.byteLength(text, 'utf8');
    const { attribution } = measureHttpHeaderAndWireMetrics({
      requestHeaders: {},
      responseHeaders: null,
      requestPayloadBytes,
      responsePayloadBytes,
      sseFramingBytes: 0,
      durationMs: totalLatencyMs,
      isStreaming: true,
      isSdkFallback: true
    });
    return {
      text,
      promptTokens,
      completionTokens,
      latencyMs: totalLatencyMs,
      requestBytes: requestPayloadBytes,
      responseBytes: responsePayloadBytes,
      resolvedModel: model,
      timing: buildTiming({
        ttftE2eMs,
        networkHeadersWaitMs: null,
        totalLatencyMs,
        completionTokens,
        providerProcessingTimeMs: null
      }),
      httpByteAttribution: attribution
    };
  }

  if (provider === 'anthropic') {
    const bodyJson = JSON.stringify({
      model,
      max_tokens: maxOutputTokens,
      temperature,
      stream: true,
      messages: [{ role: 'user', content: prompt }]
    });
    const reqHeaders = {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01'
    };
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: AbortSignal.timeout(45_000),
      headers: reqHeaders,
      body: bodyJson
    });
    const networkHeadersWaitMs = Math.max(1, Math.round(performance.now() - startedAt));
    if (!res.ok) {
      throw new Error(`Anthropic upstream HTTP ${res.status}`);
    }
    onMeta?.({ resolvedModel: model, networkHeadersWaitMs });

    let text = '';
    let ttftE2eMs: number | null = null;
    let promptTokens: number | null = null;
    let completionTokens: number | null = null;

    const { rawResponseBytes } = await readFetchSseStream(res, (_eventType, dataStr) => {
      if (!dataStr || dataStr === '[DONE]') return;
      try {
        const evt = JSON.parse(dataStr) as {
          type?: string;
          delta?: { type?: string; text?: string };
          message?: { usage?: { input_tokens?: number } };
          usage?: { output_tokens?: number };
        };
        if (evt.type === 'message_start' && typeof evt.message?.usage?.input_tokens === 'number') {
          promptTokens = evt.message.usage.input_tokens;
        } else if (evt.type === 'content_block_delta' && evt.delta?.type === 'text_delta' && typeof evt.delta.text === 'string' && evt.delta.text) {
          if (ttftE2eMs === null) ttftE2eMs = Math.max(1, Math.round(performance.now() - startedAt));
          text += evt.delta.text;
          onDelta(evt.delta.text, ttftE2eMs);
        } else if (evt.type === 'message_delta' && typeof evt.usage?.output_tokens === 'number') {
          completionTokens = evt.usage.output_tokens;
        }
      } catch {
        // Ignore malformed SSE control line
      }
    });

    const totalLatencyMs = Math.max(1, Math.round(performance.now() - startedAt));
    const finalPromptTokens = promptTokens ?? estimateTokensFallback(prompt);
    const finalCompletionTokens = completionTokens ?? estimateTokensFallback(text);
    const requestPayloadBytes = Buffer.byteLength(bodyJson, 'utf8');
    const sseFramingBytes = Math.max(0, rawResponseBytes - Buffer.byteLength(text, 'utf8'));
    const { attribution, providerProcessingTimeMs } = measureHttpHeaderAndWireMetrics({
      requestHeaders: reqHeaders,
      responseHeaders: res.headers,
      requestPayloadBytes,
      responsePayloadBytes: rawResponseBytes,
      sseFramingBytes,
      durationMs: totalLatencyMs,
      isStreaming: true
    });
    return {
      text,
      promptTokens: finalPromptTokens,
      completionTokens: finalCompletionTokens,
      latencyMs: totalLatencyMs,
      requestBytes: requestPayloadBytes,
      responseBytes: rawResponseBytes,
      resolvedModel: model,
      timing: buildTiming({
        ttftE2eMs,
        networkHeadersWaitMs,
        totalLatencyMs,
        completionTokens: finalCompletionTokens,
        providerProcessingTimeMs
      }),
      httpByteAttribution: attribution
    };
  }

  if (provider === 'cohere') {
    const bodyJson = JSON.stringify({
      model,
      max_tokens: maxOutputTokens,
      temperature,
      stream: true,
      messages: [{ role: 'user', content: prompt }]
    });
    const reqHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    };
    const res = await fetch('https://api.cohere.com/v2/chat', {
      method: 'POST',
      signal: AbortSignal.timeout(45_000),
      headers: reqHeaders,
      body: bodyJson
    });
    const networkHeadersWaitMs = Math.max(1, Math.round(performance.now() - startedAt));
    if (!res.ok) {
      throw new Error(`Cohere upstream HTTP ${res.status}`);
    }
    onMeta?.({ resolvedModel: model, networkHeadersWaitMs });

    let text = '';
    let ttftE2eMs: number | null = null;
    let promptTokens: number | null = null;
    let completionTokens: number | null = null;

    const { rawResponseBytes } = await readFetchSseStream(res, (_eventType, dataStr) => {
      if (!dataStr || dataStr === '[DONE]') return;
      try {
        const evt = JSON.parse(dataStr) as {
          type?: string;
          delta?: {
            message?: { content?: { text?: string } | Array<{ text?: string }> };
            usage?: { tokens?: { input_tokens?: number; output_tokens?: number } };
          };
        };
        if (evt.type === 'content-delta') {
          const contentNode = evt.delta?.message?.content;
          const chunkText = Array.isArray(contentNode)
            ? contentNode.map((c) => c.text || '').join('')
            : typeof contentNode?.text === 'string'
              ? contentNode.text
              : '';
          if (chunkText) {
            if (ttftE2eMs === null) ttftE2eMs = Math.max(1, Math.round(performance.now() - startedAt));
            text += chunkText;
            onDelta(chunkText, ttftE2eMs);
          }
        } else if (evt.type === 'message-end') {
          const tok = evt.delta?.usage?.tokens;
          if (typeof tok?.input_tokens === 'number') promptTokens = tok.input_tokens;
          if (typeof tok?.output_tokens === 'number') completionTokens = tok.output_tokens;
        }
      } catch {
        // Ignore malformed SSE event
      }
    });

    const totalLatencyMs = Math.max(1, Math.round(performance.now() - startedAt));
    const finalPromptTokens = promptTokens ?? estimateTokensFallback(prompt);
    const finalCompletionTokens = completionTokens ?? estimateTokensFallback(text);
    const requestPayloadBytes = Buffer.byteLength(bodyJson, 'utf8');
    const sseFramingBytes = Math.max(0, rawResponseBytes - Buffer.byteLength(text, 'utf8'));
    const { attribution, providerProcessingTimeMs } = measureHttpHeaderAndWireMetrics({
      requestHeaders: reqHeaders,
      responseHeaders: res.headers,
      requestPayloadBytes,
      responsePayloadBytes: rawResponseBytes,
      sseFramingBytes,
      durationMs: totalLatencyMs,
      isStreaming: true
    });
    return {
      text,
      promptTokens: finalPromptTokens,
      completionTokens: finalCompletionTokens,
      latencyMs: totalLatencyMs,
      requestBytes: requestPayloadBytes,
      responseBytes: rawResponseBytes,
      resolvedModel: model,
      timing: buildTiming({
        ttftE2eMs,
        networkHeadersWaitMs,
        totalLatencyMs,
        completionTokens: finalCompletionTokens,
        providerProcessingTimeMs
      }),
      httpByteAttribution: attribution
    };
  }

  let targetEndpoint: string;
  let resolvedModel = model;
  let reqHeaders: Record<string, string>;
  let includeStreamOptions = provider !== 'mistral';

  if (provider === 'azure_openai') {
    if (!endpointUrl) {
      throw new Error('AZURE_OPENAI_ENDPOINT is missing or invalid.');
    }
    const apiVersion = (process.env.AZURE_OPENAI_API_VERSION || '2024-10-21').trim();
    const deployment = (process.env.AZURE_OPENAI_DEPLOYMENT || model).trim();
    resolvedModel = deployment;
    targetEndpoint = `${endpointUrl}/openai/deployments/${encodeURIComponent(deployment)}/chat/completions?api-version=${encodeURIComponent(apiVersion)}`;
    reqHeaders = {
      'Content-Type': 'application/json',
      'api-key': apiKey
    };
  } else {
    const fixedEndpoints: Record<'openai' | 'mistral' | 'huggingface' | 'groq' | 'openrouter' | 'nvidia', string> = {
      openai: 'https://api.openai.com/v1/chat/completions',
      mistral: 'https://api.mistral.ai/v1/chat/completions',
      huggingface: 'https://router.huggingface.co/v1/chat/completions',
      groq: 'https://api.groq.com/openai/v1/chat/completions',
      openrouter: 'https://openrouter.ai/api/v1/chat/completions',
      nvidia: 'https://integrate.api.nvidia.com/v1/chat/completions'
    };
    if (provider === 'litellm') {
      if (!endpointUrl) {
        throw new Error('LITELLM_BASE_URL is missing or invalid.');
      }
      targetEndpoint = endpointUrl.endsWith('/v1')
        ? `${endpointUrl}/chat/completions`
        : `${endpointUrl}/v1/chat/completions`;
    } else {
      targetEndpoint = fixedEndpoints[provider];
    }
    reqHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      ...(provider === 'openrouter'
        ? { 'HTTP-Referer': 'https://casualwatt.local', 'X-Title': 'CasualWatt' }
        : {})
    };
  }

  let streamModel = model;
  const buildOpenAiCompatBody = (withStreamOpts: boolean, modelName = streamModel): string =>
    JSON.stringify({
      ...(provider === 'azure_openai' ? {} : { model: modelName }),
      max_tokens: maxOutputTokens,
      temperature,
      stream: true,
      ...(withStreamOpts ? { stream_options: { include_usage: true } } : {}),
      messages: [{ role: 'user', content: prompt }]
    });

  let bodyJson = buildOpenAiCompatBody(includeStreamOptions);
  let res = await fetch(targetEndpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(60_000),
    headers: reqHeaders,
    body: bodyJson
  });
  if (!res.ok && res.status === 400 && includeStreamOptions) {
    includeStreamOptions = false;
    bodyJson = buildOpenAiCompatBody(false);
    res = await fetch(targetEndpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(60_000),
      headers: reqHeaders,
      body: bodyJson
    });
  }
  if (!res.ok && res.status === 400 && provider === 'huggingface' && !streamModel.includes(':')) {
    const retryModel = `${streamModel}:fastest`;
    const retryBodyJson = buildOpenAiCompatBody(includeStreamOptions, retryModel);
    const retryRes = await fetch(targetEndpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(60_000),
      headers: reqHeaders,
      body: retryBodyJson
    });
    if (retryRes.ok) {
      res = retryRes;
      bodyJson = retryBodyJson;
      streamModel = retryModel;
      resolvedModel = retryModel;
    }
  }

  const networkHeadersWaitMs = Math.max(1, Math.round(performance.now() - startedAt));
  if (!res.ok) {
    const rawErr = await res.text().catch(() => '');
    let detail = rawErr.trim();
    try {
      const parsedErr = JSON.parse(rawErr) as { error?: { message?: string; code?: string } | string; message?: string };
      if (typeof parsedErr.error === 'string') detail = parsedErr.error;
      else if (parsedErr.error && typeof parsedErr.error === 'object') {
        detail = [parsedErr.error.code, parsedErr.error.message].filter(Boolean).join(': ');
      } else if (parsedErr.message) {
        detail = parsedErr.message;
      }
    } catch {
      // plain text fallback
    }
    const cleanDetail = detail
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 220);
    throw new Error(
      cleanDetail ? `${provider} upstream HTTP ${res.status}: ${cleanDetail}` : `${provider} upstream HTTP ${res.status}`
    );
  }
  onMeta?.({ resolvedModel, networkHeadersWaitMs });

  let text = '';
  let ttftE2eMs: number | null = null;
  let promptTokens: number | null = null;
  let completionTokens: number | null = null;

  const { rawResponseBytes } = await readFetchSseStream(res, (_eventType, dataStr) => {
    if (!dataStr || dataStr === '[DONE]') return;
    try {
      const evt = JSON.parse(dataStr) as {
        choices?: Array<{ delta?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const deltaText = evt.choices?.[0]?.delta?.content;
      if (typeof deltaText === 'string' && deltaText.length > 0) {
        if (ttftE2eMs === null) ttftE2eMs = Math.max(1, Math.round(performance.now() - startedAt));
        text += deltaText;
        onDelta(deltaText, ttftE2eMs);
      }
      if (evt.usage) {
        if (typeof evt.usage.prompt_tokens === 'number') promptTokens = evt.usage.prompt_tokens;
        if (typeof evt.usage.completion_tokens === 'number') completionTokens = evt.usage.completion_tokens;
      }
    } catch {
      // Ignore non-JSON SSE keepalive comments
    }
  });

  const totalLatencyMs = Math.max(1, Math.round(performance.now() - startedAt));
  const finalPromptTokens = promptTokens ?? estimateTokensFallback(prompt);
  const finalCompletionTokens = completionTokens ?? estimateTokensFallback(text);
  const requestPayloadBytes = Buffer.byteLength(bodyJson, 'utf8');
  const sseFramingBytes = Math.max(0, rawResponseBytes - Buffer.byteLength(text, 'utf8'));
  const { attribution, providerProcessingTimeMs } = measureHttpHeaderAndWireMetrics({
    requestHeaders: reqHeaders,
    responseHeaders: res.headers,
    requestPayloadBytes,
    responsePayloadBytes: rawResponseBytes,
    sseFramingBytes,
    durationMs: totalLatencyMs,
    isStreaming: true
  });

  return {
    text,
    promptTokens: finalPromptTokens,
    completionTokens: finalCompletionTokens,
    latencyMs: totalLatencyMs,
    requestBytes: requestPayloadBytes,
    responseBytes: rawResponseBytes,
    resolvedModel,
    timing: buildTiming({
      ttftE2eMs,
      networkHeadersWaitMs,
      totalLatencyMs,
      completionTokens: finalCompletionTokens,
      providerProcessingTimeMs
    }),
    httpByteAttribution: attribution
  };
}

async function loadLocalEnvFiles(): Promise<void> {
  for (const filename of ['.env', '.env.local']) {
    const filePath = path.resolve(process.cwd(), filename);
    let raw: string;
    try {
      raw = await fs.readFile(filePath, 'utf8');
    } catch {
      continue;
    }
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      if (!/^[A-Z0-9_]+$/.test(key)) continue;
      let val = trimmed.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!process.env[key] && val.length > 0) {
        process.env[key] = val;
      }
    }
  }
}

async function probeNvidiaGpu(): Promise<{ name: string; vramGB: number | null; powerLimitW: number | null } | null> {
  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      ['--query-gpu=name,memory.total,power.limit', '--format=csv,noheader,nounits'],
      { timeout: 1500 }
    );
    const firstLine = stdout.trim().split(/\r?\n/)[0];
    if (!firstLine) return null;
    const parts = firstLine.split(',').map((s) => s.trim());
    const name = parts[0] || '';
    if (!name) return null;
    const memMb = Number(parts[1]);
    const pwrW = Number(parts[2]);
    return {
      name,
      vramGB: Number.isFinite(memMb) && memMb > 0 ? Math.max(1, Math.round(memMb / 1024)) : null,
      powerLimitW: Number.isFinite(pwrW) && pwrW > 0 ? Math.round(pwrW) : null
    };
  } catch {
    return null;
  }
}

async function probeWindowsVideoController(): Promise<{ name: string; vramGB: number | null } | null> {
  if (os.platform() !== 'win32') return null;
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Get-CimInstance Win32_VideoController | Select-Object -First 3 Name,AdapterRAM | ConvertTo-Json -Compress'
      ],
      { timeout: 2000 }
    );
    const raw = stdout.trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Array<{ Name?: string; AdapterRAM?: number }> | { Name?: string; AdapterRAM?: number };
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const preferred =
      list.find((g) => /nvidia|geforce|rtx|gtx|radeon|rx\s/i.test(String(g.Name || ''))) || list[0];
    if (!preferred?.Name) return null;
    const adapterBytes = Number(preferred.AdapterRAM);
    const vramGB =
      Number.isFinite(adapterBytes) && adapterBytes > 0
        ? Math.max(1, Math.round(adapterBytes / (1024 ** 3)))
        : null;
    return { name: String(preferred.Name).trim(), vramGB };
  } catch {
    return null;
  }
}

async function detectHostHardware() {
  const cpus = os.cpus();
  const rawCpuModel = (cpus[0]?.model || '').trim().replace(/\s+/g, ' ');
  const cpuModel = !rawCpuModel || /^unknown$/i.test(rawCpuModel)
    ? `${os.platform()}/${os.arch()} CPU`
    : rawCpuModel;
  const cpuCores = Math.max(1, cpus.length || 1);
  const ramGB = Math.max(1, Math.round(os.totalmem() / (1024 ** 3)));
  const platform = os.platform();
  const arch = os.arch();
  const hostname = os.hostname();

  const nvidia = await probeNvidiaGpu();
  const winGpu = nvidia ? null : await probeWindowsVideoController();
  const gpuName = nvidia?.name || winGpu?.name || null;
  const gpuVramGB = nvidia?.vramGB || winGpu?.vramGB || null;
  const gpuPowerLimitW = nvidia?.powerLimitW || null;

  const isAppleSilicon = platform === 'darwin' && /apple|arm/i.test(`${cpuModel} ${arch}`);
  const isNvidia = Boolean(nvidia || (gpuName && /nvidia|geforce|rtx|gtx|quadro|tesla/i.test(gpuName)));
  const isAmdGpu = Boolean(gpuName && /amd|radeon/i.test(gpuName) && !/graphics/i.test(gpuName));

  let category: 'apple_silicon' | 'nvidia_gpu' | 'amd_gpu' | 'cpu_only' = 'cpu_only';
  if (isAppleSilicon) category = 'apple_silicon';
  else if (isNvidia) category = 'nvidia_gpu';
  else if (isAmdGpu) category = 'amd_gpu';

  let idleWatts = 35;
  let maxComputeWatts = 125;
  let memoryBandwidthGBs = 80;
  let effectiveVramGB = gpuVramGB || Math.max(4, Math.round(ramGB * 0.65));
  let efficiencyCoefficient = 1.35;

  if (category === 'apple_silicon') {
    const isMaxOrUltra = /max|ultra/i.test(cpuModel);
    idleWatts = isMaxOrUltra ? 10 : 6;
    maxComputeWatts = isMaxOrUltra ? 95 : 45;
    memoryBandwidthGBs = /ultra/i.test(cpuModel) ? 800 : /max/i.test(cpuModel) ? 450 : /pro/i.test(cpuModel) ? 200 : 120;
    effectiveVramGB = ramGB;
    efficiencyCoefficient = 0.72;
  } else if (category === 'nvidia_gpu') {
    idleWatts = 45;
    maxComputeWatts = gpuPowerLimitW ? Math.round(gpuPowerLimitW + 65) : 260;
    memoryBandwidthGBs = (gpuVramGB || 8) >= 24 ? 950 : (gpuVramGB || 8) >= 16 ? 700 : (gpuVramGB || 8) >= 12 ? 480 : 288;
    efficiencyCoefficient = 1.0;
  } else if (category === 'amd_gpu') {
    idleWatts = 48;
    maxComputeWatts = 280;
    memoryBandwidthGBs = (gpuVramGB || 8) >= 20 ? 850 : 420;
    efficiencyCoefficient = 1.12;
  } else {
    idleWatts = platform === 'linux' && ramGB <= 32 ? 20 : 32;
    maxComputeWatts = Math.min(220, Math.max(45, 30 + cpuCores * 5));
    memoryBandwidthGBs = /apple|ddr5|ryzen 7|ryzen 9|core ultra/i.test(cpuModel) ? 95 : 55;
    efficiencyCoefficient = 1.45;
  }

  const displayName = gpuName ? `${gpuName} + ${cpuModel}` : `${cpuModel} (${cpuCores} threads, ${ramGB}GB RAM)`;

  return {
    detected: true,
    hostname,
    osPlatform: platform,
    osArch: arch,
    cpuModel,
    cpuCores,
    ramGB,
    gpuName,
    gpuVramGB,
    gpuPowerLimitW,
    source: 'local_os_probe' as const,
    profile: {
      id: `auto-${platform}-${arch}`,
      name: displayName,
      category,
      architecture: `${platform}/${arch} • ${cpuCores} cores • ${ramGB}GB RAM`,
      idleWatts,
      maxComputeWatts,
      memoryBandwidthGBs,
      vramGB: effectiveVramGB,
      efficiencyCoefficient,
      notes: gpuName
        ? `Auto-detected device: ${cpuModel} (${cpuCores}T, ${ramGB}GB RAM) + ${gpuName}${gpuVramGB ? ` (${gpuVramGB}GB VRAM)` : ''}.`
        : `Auto-detected device: ${cpuModel} (${cpuCores}T, ${ramGB}GB RAM) on ${platform}/${arch}.`
    }
  };
}

async function startServer() {
  await loadLocalEnvFiles();
  const netCfg = resolveNetworkConfig();
  const app = express();
  app.use(express.json({ limit: '5mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok', service: 'casualwatt-web-server' });
  });

  app.get('/api/system/network-info', (_req: Request, res: Response) => {
    const bridgeCfg = resolveValidatedBridgeTarget();
    res.json({
      host: netCfg.host,
      port: netCfg.port,
      bindOrigin: netCfg.bindOrigin,
      dockerOrLabDetected: netCfg.dockerOrLabDetected,
      webServerActive: true,
      executionModeDefault: 'live_interactive',
      proxyBridgePath: '/api/bridge',
      bridgeConfiguredTarget: bridgeCfg.targetUrl
    });
  });

  const handleBridgeProxy = async (req: Request, res: Response) => {
    const subpath = req.path.replace(/^\/api\/bridge/, '') || '/';
    if (!isAllowedBridgeSubpath(subpath)) {
      res.status(404).json({ error: `Unsupported bridge endpoint: ${subpath}` });
      return;
    }

    const { targetUrl, error } = resolveValidatedBridgeTarget();
    if (!targetUrl) {
      res.status(400).json({ error: error || 'Sensor Bridge target is not validly configured.' });
      return;
    }

    const isSessionOp = subpath.startsWith('/session/');
    const timeoutMs = isSessionOp ? 300_000 : 4_000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const upstreamUrl = `${targetUrl}${subpath}`;
      const method = req.method.toUpperCase();
      if (method === 'POST' && !requireOptionalApiToken(req, res)) {
        return;
      }

      const headers: Record<string, string> = {};
      const bridgeToken = (process.env.CASUALWATT_BRIDGE_TOKEN || '').trim();
      if (bridgeToken) {
        headers['Authorization'] = `Bearer ${bridgeToken}`;
      }
      let body: string | undefined;

      if (method === 'POST') {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(req.body && typeof req.body === 'object' ? req.body : {});
      }

      const upstreamRes = await fetch(upstreamUrl, {
        method,
        headers,
        body,
        signal: controller.signal
      });
      const text = await upstreamRes.text();
      let jsonBody: unknown = null;
      try {
        jsonBody = text ? JSON.parse(text) : {};
      } catch {
        jsonBody = { error: 'Non-JSON response from Sensor Bridge', detail: text.slice(0, 240) };
      }

      res.status(upstreamRes.status).json(jsonBody);
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      res.status(isAbort ? 504 : 502).json({
        available: false,
        unavailable: true,
        error: isAbort
          ? 'Sensor Bridge request timed out.'
          : 'CasualWatt Python Sensor Bridge is offline or unreachable at configured backend target.'
      });
    } finally {
      clearTimeout(timer);
    }
  };

  app.get('/api/bridge', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Specify a Sensor Bridge route such as /api/bridge/probe' });
  });

  app.get('/api/bridge/status', async (_req: Request, res: Response) => {
    const { targetUrl, error } = resolveValidatedBridgeTarget();
    const running = targetUrl ? await probeBridgeHealth(targetUrl, 700) : false;
    res.json({
      running,
      managedByServer: Boolean(managedBridgeState.child),
      pid: managedBridgeState.pid,
      targetUrl,
      startedAt: managedBridgeState.startedAt,
      lastError: error || managedBridgeState.lastError,
      lastExitCode: managedBridgeState.lastExitCode
    });
  });

  app.post('/api/bridge/start', async (req: Request, res: Response) => {
    if (!requireOptionalApiToken(req, res)) return;
    const result = await ensureSensorBridgeRunning();
    let probe: unknown = null;
    if (result.running && result.targetUrl) {
      try {
        const headers: Record<string, string> = {};
        const bridgeToken = (process.env.CASUALWATT_BRIDGE_TOKEN || '').trim();
        if (bridgeToken) headers['Authorization'] = `Bearer ${bridgeToken}`;
        const probeRes = await fetch(`${result.targetUrl}/probe`, {
          headers,
          signal: AbortSignal.timeout(2_500)
        });
        if (probeRes.ok) {
          probe = await probeRes.json();
        }
      } catch {
        // leave probe null if /probe temporarily fails
      }
    }
    res.status(result.ok ? 200 : 500).json({ ...result, probe });
  });

  app.post('/api/bridge/stop', (req: Request, res: Response) => {
    if (!requireOptionalApiToken(req, res)) return;
    const stopped = stopManagedSensorBridge();
    res.json({ ok: true, stopped });
  });

  app.use('/api/bridge', (req: Request, res: Response, next) => {
    if (req.method === 'GET' || req.method === 'POST') {
      void handleBridgeProxy(req, res);
      return;
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get('/api/ollama/status', async (_req: Request, res: Response) => {
    const { targetUrl, error } = resolveValidatedOllamaTarget();
    const probed = targetUrl ? await probeOllamaServer(targetUrl, 800) : { reachable: false };
    if (!probed.reachable && !managedOllamaState.binaryFound && managedOllamaState.lastCode === null) {
      await resolveOllamaBinary();
    }
    res.json({
      running: probed.reachable,
      managedByServer: Boolean(managedOllamaState.child),
      pid: managedOllamaState.pid,
      targetUrl,
      binaryFound: probed.reachable ? true : managedOllamaState.binaryFound,
      binaryVersion: managedOllamaState.binaryVersion,
      version: probed.version ?? null,
      modelCount: probed.modelCount ?? null,
      startedAt: managedOllamaState.startedAt,
      lastCode: probed.reachable
        ? probed.modelCount === 0
          ? 'no_models'
          : 'ok'
        : managedOllamaState.lastCode,
      lastError: error || (probed.reachable ? null : managedOllamaState.lastError),
      lastSuggestion: probed.reachable
        ? probed.modelCount === 0
          ? 'Ollama è attivo ma non ha modelli scaricati: esegui "ollama pull llama3.2:1b".'
          : null
        : managedOllamaState.lastSuggestion
    });
  });

  app.post('/api/ollama/start', async (req: Request, res: Response) => {
    if (!requireOptionalApiToken(req, res)) return;
    const result = await ensureOllamaRunning();
    res.status(result.ok ? 200 : 500).json(result);
  });

  app.post('/api/ollama/stop', (req: Request, res: Response) => {
    if (!requireOptionalApiToken(req, res)) return;
    const stopped = stopManagedOllama();
    res.json({ ok: true, stopped });
  });

  app.get('/api/llama-server/status', async (req: Request, res: Response) => {
    const rawPort = req.query.port;
    const portNum =
      typeof rawPort === 'string' && rawPort.trim()
        ? Number(rawPort)
        : managedLlamaServerState.port || 8081;
    const safePort = Number.isInteger(portNum) && portNum >= 1024 && portNum <= 65535 ? portNum : 8081;
    const probed = await probeLlamaServerHealth(safePort, 900);
    res.json({
      running: probed.reachable,
      loading: probed.loading,
      managedByServer: Boolean(managedLlamaServerState.child),
      pid: managedLlamaServerState.pid,
      targetUrl: `http://127.0.0.1:${safePort}`,
      model: managedLlamaServerState.model,
      activeModel: probed.activeModel,
      port: safePort,
      ctxSize: managedLlamaServerState.ctxSize,
      ngl: managedLlamaServerState.ngl,
      startedAt: managedLlamaServerState.startedAt,
      lastCode: probed.reachable ? 'ok' : probed.loading ? 'loading' : managedLlamaServerState.lastCode,
      lastError: probed.reachable || probed.loading ? null : managedLlamaServerState.lastError,
      lastSuggestion: probed.reachable ? null : managedLlamaServerState.lastSuggestion
    });
  });

  app.post('/api/llama-server/start', async (req: Request, res: Response) => {
    if (!requireOptionalApiToken(req, res)) return;
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const result = await ensureLlamaServerRunning(body);
    res.status(result.ok ? 200 : result.code === 'invalid_params' ? 400 : 500).json(result);
  });

  app.post('/api/llama-server/stop', async (req: Request, res: Response) => {
    if (!requireOptionalApiToken(req, res)) return;
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const rawPort = body.port;
    const portNum =
      rawPort === undefined || rawPort === null || rawPort === ''
        ? managedLlamaServerState.port || 8081
        : Number(rawPort);
    if (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65535) {
      res.status(400).json({ ok: false, stopped: false, running: false, error: 'Porta non valida (1024-65535).' });
      return;
    }
    const result = await stopManagedLlamaServer(portNum);
    res.status(result.ok ? 200 : 500).json(result);
  });

  app.post('/api/evaluate/code', async (req: Request, res: Response) => {
    if (!requireOptionalApiToken(req, res)) return;
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const language = typeof body.language === 'string' ? body.language.toLowerCase() : 'python';
    if (language !== 'python') {
      res.status(400).json({ executed: false, indeterminate: true, error: 'Only python sandbox evaluation is supported.' });
      return;
    }

    const rawCode = typeof body.code === 'string' ? body.code : '';
    if (!rawCode.trim() || rawCode.length > 32_000) {
      res.status(400).json({ executed: false, indeterminate: false, passed: false, passedCount: 0, totalCount: 0, error: 'Invalid or oversized code payload.' });
      return;
    }

    const entryPoint = typeof body.entryPoint === 'string' ? body.entryPoint.trim() : '';
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(entryPoint)) {
      res.status(400).json({ executed: false, indeterminate: true, error: 'Invalid entryPoint identifier.' });
      return;
    }

    const tests = Array.isArray(body.tests) ? body.tests : [];
    if (tests.length === 0 || tests.length > 25) {
      res.status(400).json({ executed: false, indeterminate: true, error: 'Tests array must contain 1 to 25 test cases.' });
      return;
    }

    const timeoutSeconds = typeof body.timeoutSeconds === 'number' && Number.isFinite(body.timeoutSeconds)
      ? Math.min(10, Math.max(1, Math.round(body.timeoutSeconds)))
      : 3;

    const fencedMatch = rawCode.match(/```(?:python|py)?\s*\r?\n([\s\S]*?)```/i);
    const candidateSource = (fencedMatch ? fencedMatch[1] : rawCode).trim();

    if (!candidateSource) {
      res.json({
        executed: true,
        indeterminate: false,
        passed: false,
        passedCount: 0,
        totalCount: tests.length,
        details: [],
        error: 'Empty Python candidate source'
      });
      return;
    }

    let sandboxDir: string | null = null;
    try {
      sandboxDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cw-py-sandbox-'));
      const resolveInSandbox = (filename: string): string => {
        const resolved = path.resolve(sandboxDir!, filename);
        if (!resolved.startsWith(sandboxDir! + path.sep)) {
          throw new Error('Sandbox path escape detected');
        }
        return resolved;
      };

      const runnerScript = `
import ast
import builtins as _py_builtins
import copy
import importlib
import json
import os
import sys

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
with open(os.path.join(BASE_DIR, "tests.json"), "r", encoding="utf-8") as fh:
    spec = json.load(fh)

try:
    import resource
    resource.setrlimit(resource.RLIMIT_CPU, (${timeoutSeconds}, ${timeoutSeconds}))
    resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))
except Exception:
    pass

_ALLOWED_STDLIB_MODULES = frozenset({
    "math", "cmath", "decimal", "fractions", "statistics",
    "itertools", "functools", "collections", "heapq", "bisect",
    "re", "string", "typing", "dataclasses", "enum", "operator",
    "random", "json", "copy", "datetime", "array",
})

_BLOCKED_ATTRS = frozenset({
    "__subclasses__", "__builtins__", "__globals__", "__class__",
    "__bases__", "__mro__", "__import__", "__loader__", "__spec__",
    "__code__", "__closure__", "__dict__", "__getattribute__",
    "__setattr__", "__delattr__", "__reduce__", "__reduce_ex__",
    "gi_frame", "cr_frame", "ag_frame", "f_globals", "f_locals",
    "f_builtins", "f_back",
})

_BLOCKED_NAMES = frozenset({
    "__import__", "eval", "exec", "compile", "open", "input",
    "breakpoint", "globals", "locals", "vars", "getattr",
    "setattr", "delattr", "memoryview",
})

def _validate_ast(source_text):
    tree = ast.parse(source_text, filename="candidate.py", mode="exec")
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                root = (alias.name or "").split(".", 1)[0]
                if root not in _ALLOWED_STDLIB_MODULES:
                    raise ImportError(f"Import of module '{alias.name}' is blocked in sandbox")
        elif isinstance(node, ast.ImportFrom):
            if node.level and node.level > 0:
                raise ImportError("Relative imports are blocked in sandbox")
            root = (node.module or "").split(".", 1)[0]
            if root not in _ALLOWED_STDLIB_MODULES:
                raise ImportError(f"Import from module '{node.module}' is blocked in sandbox")
        elif isinstance(node, ast.Attribute):
            if node.attr in _BLOCKED_ATTRS:
                raise SecurityError(f"Access to restricted attribute '{node.attr}' is blocked")
        elif isinstance(node, ast.Name):
            if node.id in _BLOCKED_NAMES:
                raise SecurityError(f"Use of restricted symbol '{node.id}' is blocked")
    return tree

class SecurityError(Exception):
    pass

def _safe_import(name, globals=None, locals=None, fromlist=(), level=0):
    if level != 0:
        raise ImportError("Relative imports are blocked in sandbox")
    root = (name or "").split(".", 1)[0]
    if root not in _ALLOWED_STDLIB_MODULES:
        raise ImportError(f"Import of module '{name}' is blocked in sandbox")
    return importlib.import_module(name) if not fromlist else _py_builtins.__import__(name, globals, locals, fromlist, 0)

_SAFE_BUILTIN_NAMES = (
    "abs", "all", "any", "ascii", "bin", "bool", "bytearray", "bytes",
    "callable", "chr", "complex", "dict", "divmod", "enumerate", "filter",
    "float", "format", "frozenset", "hash", "hex", "int", "isinstance",
    "issubclass", "iter", "len", "list", "map", "max", "min", "next",
    "object", "oct", "ord", "pow", "print", "range", "repr", "reversed",
    "round", "set", "slice", "sorted", "str", "sum", "tuple", "type", "zip",
    "Exception", "ValueError", "TypeError", "KeyError", "IndexError",
    "ZeroDivisionError", "RuntimeError", "StopIteration", "AssertionError",
    "ArithmeticError", "LookupError", "NotImplementedError", "OverflowError",
    "__build_class__",
)

_SAFE_BUILTINS = {k: getattr(_py_builtins, k) for k in _SAFE_BUILTIN_NAMES if hasattr(_py_builtins, k)}
_SAFE_BUILTINS["__import__"] = _safe_import

# Block network, dynamic native loading, and subprocess modules in candidate execution
for blocked in ("socket", "ssl", "http", "urllib", "subprocess", "shutil", "ctypes", "multiprocessing", "ftplib", "smtplib"):
    sys.modules[blocked] = None

def strict_equal(a, b):
    if isinstance(a, bool) or isinstance(b, bool):
        return type(a) is bool and type(b) is bool and a == b
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(strict_equal(x, y) for x, y in zip(a, b))
    if isinstance(a, dict) and isinstance(b, dict):
        return set(a.keys()) == set(b.keys()) and all(strict_equal(a[k], b[k]) for k in a)
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return abs(float(a) - float(b)) <= 1e-9
    return type(a) is type(b) and a == b

ns = {"__name__": "candidate_module", "__builtins__": _SAFE_BUILTINS}
with open(os.path.join(BASE_DIR, "candidate.py"), "r", encoding="utf-8") as fh:
    src = fh.read()

entry_name = spec["entry_point"]
test_cases = spec["tests"]
results = []

try:
    tree = _validate_ast(src)
    code_obj = compile(tree, "candidate.py", "exec")
    exec(code_obj, ns, ns)
except Exception as exc:
    print(json.dumps({
        "executed": True,
        "passed": False,
        "passedCount": 0,
        "totalCount": len(test_cases),
        "details": [],
        "error": f"Compile/Import error: {type(exc).__name__}: {exc}"
    }))
    sys.exit(0)

fn = ns.get(entry_name)
if not callable(fn):
    print(json.dumps({
        "executed": True,
        "passed": False,
        "passedCount": 0,
        "totalCount": len(test_cases),
        "details": [],
        "error": f"Function '{entry_name}' not defined"
    }))
    sys.exit(0)

passed_count = 0
for idx, tc in enumerate(test_cases):
    args = copy.deepcopy(tc.get("input", []))
    args_snapshot = copy.deepcopy(args)
    expected_exc = tc.get("expectedException")
    expected_out = tc.get("expectedOutput")
    try:
        actual = fn(*args)
        if expected_exc:
            results.append({"index": idx, "passed": False, "error": f"Expected exception {expected_exc}, got {repr(actual)}"})
        elif strict_equal(actual, expected_out):
            passed_count += 1
            results.append({"index": idx, "passed": True})
        else:
            results.append({"index": idx, "passed": False, "error": f"Expected {repr(expected_out)}, got {repr(actual)}"})
    except Exception as exc:
        if expected_exc and type(exc).__name__ == expected_exc:
            passed_count += 1
            results.append({"index": idx, "passed": True})
        else:
            results.append({"index": idx, "passed": False, "error": f"Raised {type(exc).__name__}: {exc}"})

print(json.dumps({
    "executed": True,
    "passed": passed_count == len(test_cases),
    "passedCount": passed_count,
    "totalCount": len(test_cases),
    "details": results,
    "error": None
}))
`.trimStart();

      const runnerPath = resolveInSandbox('runner.py');
      await Promise.all([
        fs.writeFile(resolveInSandbox('candidate.py'), candidateSource, 'utf8'),
        fs.writeFile(resolveInSandbox('tests.json'), JSON.stringify({ entry_point: entryPoint, tests }), 'utf8'),
        fs.writeFile(runnerPath, runnerScript, 'utf8')
      ]);

      const py = await resolvePythonCommand();
      const { stdout } = await execFileAsync(py.cmd, [...py.prefixArgs, '-I', '-B', runnerPath], {
        cwd: sandboxDir,
        timeout: timeoutSeconds * 1000 + 500,
        maxBuffer: 256 * 1024,
        env: buildPythonChildEnv()
      });

      const parsed = JSON.parse(stdout.trim() || '{}') as Record<string, unknown>;
      res.json({
        executed: Boolean(parsed.executed),
        indeterminate: false,
        passed: Boolean(parsed.passed),
        passedCount: Number(parsed.passedCount || 0),
        totalCount: Number(parsed.totalCount || tests.length),
        details: Array.isArray(parsed.details) ? parsed.details : [],
        error: typeof parsed.error === 'string' ? parsed.error : null
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sandbox execution failed';
      const isMissingRuntime = /ENOENT/i.test(msg);
      const isTimeout = /ETIMEDOUT|killed/i.test(msg);
      res.json({
        executed: !isMissingRuntime,
        indeterminate: isMissingRuntime,
        passed: false,
        passedCount: 0,
        totalCount: tests.length,
        details: [],
        error: isTimeout ? `Execution timed out after ${timeoutSeconds}s` : msg
      });
    } finally {
      if (sandboxDir) {
        await fs.rm(sandboxDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  });

  const ALLOWED_SEMANTIC_TASK_CLASSES = new Set<MaefTaskClass>([
    'numeric_exact_or_tol',
    'multiple_choice',
    'exact_canonical',
    'structured_json_value',
    'bayesian_distribution',
    'code_execution',
    'instruction_constraints_only',
    'factual_open_ended',
    'reasoning_open_ended',
    'hybrid_constrained_open_ended',
    'reference_free_generation'
  ]);

  const SEMANTIC_JUDGE_GEMINI_SCHEMA = {
    type: Type.OBJECT,
    properties: {
      verdict: { type: Type.STRING },
      rubric_scores: {
        type: Type.OBJECT,
        properties: {
          factual_accuracy: { type: Type.INTEGER },
          completeness: { type: Type.INTEGER },
          reasoning_coherence: { type: Type.INTEGER },
          relevance_and_non_hallucination: { type: Type.INTEGER }
        },
        required: [
          'factual_accuracy',
          'completeness',
          'reasoning_coherence',
          'relevance_and_non_hallucination'
        ]
      },
      confidence: { type: Type.NUMBER },
      evidence_spans: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            source: { type: Type.STRING },
            quote: { type: Type.STRING },
            char_start: { type: Type.INTEGER },
            char_end: { type: Type.INTEGER },
            dimension: { type: Type.STRING },
            claim: { type: Type.STRING }
          },
          required: ['source', 'quote', 'dimension', 'claim']
        }
      },
      rationale: { type: Type.STRING }
    },
    required: ['verdict', 'rubric_scores', 'confidence', 'evidence_spans', 'rationale']
  };

  app.post('/api/evaluate/semantic', async (req: Request, res: Response) => {
    if (!requireOptionalApiToken(req, res)) return;
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const providerRaw = typeof body.provider === 'string' ? body.provider.trim() : 'gemini';
    if (!isCloudProviderId(providerRaw)) {
      res.status(400).json({ error_code: 'invalid_provider', message: 'Unsupported semantic judge provider id.' });
      return;
    }
    const spec = ALLOWLISTED_PROVIDERS[providerRaw];
    if (spec.capability !== 'chat_completions') {
      res.status(400).json({
        error_code: 'provider_not_text_judge_capable',
        message: `Provider "${spec.id}" does not support text semantic judge evaluation.`
      });
      return;
    }

    const taskId = typeof body.taskId === 'string' ? body.taskId.trim().slice(0, 128) : '';
    const prompt = typeof body.prompt === 'string' ? body.prompt : '';
    const candidateResponse = typeof body.candidateResponse === 'string' ? body.candidateResponse : '';
    const referenceAnswer = typeof body.referenceAnswer === 'string' ? body.referenceAnswer : null;
    const rubricCriteria = typeof body.rubricCriteria === 'string' ? body.rubricCriteria : null;
    const candidateModelId = typeof body.candidateModelId === 'string' ? body.candidateModelId.trim().slice(0, 160) : null;
    const taskClassRaw = typeof body.taskClass === 'string' ? body.taskClass.trim() : 'factual_open_ended';

    if (!taskId || !/^[A-Za-z0-9._:-]{1,128}$/.test(taskId)) {
      res.status(400).json({ error_code: 'invalid_task_id', message: 'Valid taskId is required.' });
      return;
    }
    if (!ALLOWED_SEMANTIC_TASK_CLASSES.has(taskClassRaw as MaefTaskClass)) {
      res.status(400).json({ error_code: 'invalid_task_class', message: 'Unsupported MAEF taskClass.' });
      return;
    }
    if (!prompt.trim() || prompt.length > 32_000) {
      res.status(400).json({ error_code: 'invalid_prompt', message: 'Prompt must be non-empty and under 32,000 characters.' });
      return;
    }
    if (!candidateResponse.trim() || candidateResponse.length > 32_000) {
      res.status(400).json({
        error_code: 'invalid_candidate_response',
        message: 'candidateResponse must be non-empty and under 32,000 characters.'
      });
      return;
    }
    if (referenceAnswer && referenceAnswer.length > 32_000) {
      res.status(400).json({ error_code: 'invalid_reference_answer', message: 'referenceAnswer exceeds 32,000 characters.' });
      return;
    }
    if (rubricCriteria && rubricCriteria.length > 8_000) {
      res.status(400).json({ error_code: 'invalid_rubric_criteria', message: 'rubricCriteria exceeds 8,000 characters.' });
      return;
    }

    const minConfidence =
      typeof body.minConfidence === 'number' && Number.isFinite(body.minConfidence)
        ? Math.min(1.0, Math.max(0.0, body.minConfidence))
        : 0.6;
    const allowReferenceFreeFactualVerdict = body.allowReferenceFreeFactualVerdict === true;
    const estimateJudgeEnergy = body.estimateJudgeEnergy === true;

    const safeModel = resolveValidatedCloudModel(spec, body.model);

    const cfg = getProviderConfig(spec);
    if (!cfg.configured || !cfg.apiKey) {
      const envDesc = spec.endpointEnvVar ? `${spec.envVar} and valid ${spec.endpointEnvVar}` : spec.envVar;
      res.status(503).json({
        error_code: 'provider_key_missing',
        provider: spec.id,
        envVar: envDesc,
        message: `Server environment configuration (${envDesc}) is missing or invalid.`
      });
      return;
    }

    const judgeRequest: MaefSemanticJudgeRequest = {
      taskId,
      taskClass: taskClassRaw as MaefTaskClass,
      prompt,
      candidateResponse,
      referenceAnswer,
      rubricCriteria,
      candidateModelId,
      judgeProvider: spec.id,
      judgeModelId: safeModel,
      minConfidence,
      allowReferenceFreeFactualVerdict
    };
    const promptBundle = buildSemanticJudgePrompt(judgeRequest);

    try {
      const startedAt = performance.now();
      let rawText = '';
      let promptTokens: number | null = null;
      let completionTokens: number | null = null;

      if (spec.id === 'gemini') {
        const ai = new GoogleGenAI({
          apiKey: cfg.apiKey,
          httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
        });
        const response = await ai.models.generateContent({
          model: safeModel,
          contents: promptBundle.userPrompt,
          config: {
            systemInstruction: promptBundle.systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: SEMANTIC_JUDGE_GEMINI_SCHEMA,
            seed: 42
          }
        });
        rawText = typeof response.text === 'string' ? response.text : '';
        promptTokens =
          typeof response.usageMetadata?.promptTokenCount === 'number'
            ? response.usageMetadata.promptTokenCount
            : null;
        completionTokens =
          typeof response.usageMetadata?.candidatesTokenCount === 'number'
            ? response.usageMetadata.candidatesTokenCount
            : null;
      } else {
        const combinedPrompt = `${promptBundle.systemInstruction}\n\n${promptBundle.userPrompt}`;
        const output = await callCloudUpstream({
          provider: spec.id as Exclude<CloudProviderId, 'bytedance' | 'kling_ai' | 'runway'>,
          model: safeModel,
          prompt: combinedPrompt,
          maxOutputTokens: 1024,
          temperature: 0.0,
          apiKey: cfg.apiKey,
          endpointUrl: cfg.endpointUrl
        });
        rawText = output.text;
        promptTokens = output.promptTokens;
        completionTokens = output.completionTokens;
      }

      const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
      let isolatedJudgeEnergyJ: number | null = null;
      if (
        estimateJudgeEnergy &&
        promptTokens !== null &&
        completionTokens !== null &&
        (promptTokens > 0 || completionTokens > 0)
      ) {
        try {
          const est = await runPythonCloudEstimate({
            provider: spec.id,
            model: safeModel,
            promptTokens,
            completionTokens,
            durationS: latencyMs / 1000
          });
          const estStatus = typeof est.status === 'string' ? est.status.toUpperCase() : 'UNAVAILABLE';
          const estJ = typeof est.total_energy_j === 'number' ? est.total_energy_j : null;
          if (
            estStatus !== 'UNAVAILABLE' &&
            estStatus !== 'INVALID' &&
            estJ !== null &&
            Number.isFinite(estJ) &&
            estJ >= 0
          ) {
            isolatedJudgeEnergyJ = Number(estJ.toFixed(6));
          }
        } catch {
          // Fail closed: isolated judge energy remains null if estimation is unavailable
          isolatedJudgeEnergyJ = null;
        }
      }
      const guarded = evaluateSemanticJudgeResponse(judgeRequest, rawText, {
        judgePromptTokens: promptTokens,
        judgeCompletionTokens: completionTokens,
        judgeLatencyMs: latencyMs,
        judgeEnergyJ: isolatedJudgeEnergyJ
      });
      res.json(guarded);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Semantic judge evaluation failed';
      const isKeyError = /API_KEY_INVALID|invalid api key|incorrect api key|unauthorized|authentication/i.test(message);
      res.status(isKeyError ? 503 : 502).json({
        error_code: isKeyError ? 'provider_key_invalid' : 'semantic_judge_upstream_error',
        provider: spec.id,
        message
      });
    }
  });

  app.get('/api/system/hardware', async (_req: Request, res: Response) => {
    try {
      const info = await detectHostHardware();
      res.json(info);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Hardware probe failed' });
    }
  });

  function isStrictLocalDesktopRequest(req: Request): boolean {
    if (process.env.K_SERVICE || process.env.CLOUD_RUN_JOB) {
      return false;
    }
    if (req.headers['x-forwarded-for'] || req.headers['x-forwarded-host']) {
      return false;
    }
    const remoteAddr = String(req.socket.remoteAddress || '').trim();
    const isLoopbackRemote =
      remoteAddr === '127.0.0.1' ||
      remoteAddr === '::1' ||
      remoteAddr === '::ffff:127.0.0.1';
    if (!isLoopbackRemote) {
      return false;
    }
    const rawHost = String(req.headers.host || '').trim().toLowerCase();
    const hostWithoutPort = rawHost.startsWith('[')
      ? rawHost.slice(1, rawHost.indexOf(']') > 0 ? rawHost.indexOf(']') : rawHost.length)
      : rawHost.split(':')[0];
    if (hostWithoutPort !== 'localhost' && hostWithoutPort !== '127.0.0.1' && hostWithoutPort !== '::1') {
      return false;
    }
    const originHeader = req.headers.origin;
    if (typeof originHeader === 'string' && originHeader.trim()) {
      try {
        const originUrl = new URL(originHeader);
        const originHost = originUrl.hostname.toLowerCase();
        if (originHost !== 'localhost' && originHost !== '127.0.0.1' && originHost !== '[::1]' && originHost !== '::1') {
          return false;
        }
      } catch {
        return false;
      }
    }
    if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
      return false;
    }
    return (
      process.platform === 'win32' ||
      process.platform === 'darwin' ||
      process.platform === 'linux'
    );
  }

  app.get('/api/cloud/providers', (req: Request, res: Response) => {
    const dotEnvCache = readDotEnvOverrides();
    const providers = (Object.values(ALLOWLISTED_PROVIDERS) as ProviderSpec[]).map((spec) => {
      const cfg = getProviderConfig(spec, dotEnvCache);
      return {
        id: spec.id,
        label: spec.label,
        envVar: spec.endpointEnvVar ? `${spec.envVar} + ${spec.endpointEnvVar}` : spec.envVar,
        configured: cfg.configured,
        capability: spec.capability,
        isEcoLogitsNative: spec.isEcoLogitsNative,
        defaultModel: spec.defaultModel,
        models: spec.models
      };
    });
    res.json({
      providers,
      canOpenLocalEnv: isStrictLocalDesktopRequest(req)
    });
  });

  app.post('/api/cloud/open-env', async (req: Request, res: Response) => {
    if (req.headers['x-requested-with'] !== 'CasualWatt-UI' || !isStrictLocalDesktopRequest(req)) {
      res.status(403).json({
        error: 'Apertura locale di .env consentita solo da desktop su localhost (non disponibile in anteprima cloud).'
      });
      return;
    }

    try {
      const baseDir = path.resolve(process.cwd());
      const envPath = path.resolve(baseDir, '.env');
      const envExamplePath = path.resolve(baseDir, '.env.example');

      if (!envPath.startsWith(baseDir + path.sep) || !envExamplePath.startsWith(baseDir + path.sep)) {
        res.status(400).json({ error: 'Invalid .env path confinement' });
        return;
      }

      let created = false;
      try {
        await fs.access(envPath);
      } catch {
        let initialTemplate = '# CasualWatt Local Environment\n';
        try {
          initialTemplate = await fs.readFile(envExamplePath, 'utf8');
        } catch {
          // Use minimal template if .env.example is absent
        }
        try {
          await fs.writeFile(envPath, initialTemplate, { encoding: 'utf8', flag: 'wx' });
          created = true;
        } catch (writeErr: unknown) {
          const code = (writeErr as { code?: string })?.code;
          if (code !== 'EEXIST') throw writeErr;
        }
      }

      let cmd: string;
      let args: string[];
      if (process.platform === 'win32') {
        cmd = 'notepad.exe';
        args = [envPath];
      } else if (process.platform === 'darwin') {
        cmd = 'open';
        args = ['-t', envPath];
      } else {
        cmd = 'xdg-open';
        args = [envPath];
      }

      await new Promise<void>((resolve, reject) => {
        const child = spawn(cmd, args, {
          detached: true,
          stdio: 'ignore',
          shell: false
        });
        let settled = false;
        child.once('error', (err) => {
          if (!settled) {
            settled = true;
            reject(err);
          }
        });
        child.once('spawn', () => {
          if (!settled) {
            settled = true;
            child.unref();
            resolve();
          }
        });
      });

      res.json({ ok: true, created });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Impossibile aprire il file .env nell editor di sistema'
      });
    }
  });

  async function runPythonCloudEstimate(input: {
    provider: string;
    model: string;
    promptTokens: number;
    completionTokens: number;
    durationS?: number | null;
    gpuId?: string | null;
    batchSize?: number;
    tp?: number | null;
    dtypeBytes?: number | null;
    pue?: number | null;
    zone?: string | null;
  }): Promise<Record<string, unknown>> {
    const providerSafe = input.provider.trim().slice(0, 64);
    const modelSafe = input.model.trim().slice(0, 160);
    const args = [
      '-B',
      '-s',
      '-m',
      'casualwatt.cli',
      'cloud-estimate',
      '--provider',
      providerSafe,
      '--model',
      modelSafe,
      '--prompt-tokens',
      String(Math.max(0, Math.round(input.promptTokens))),
      '--completion-tokens',
      String(Math.max(0, Math.round(input.completionTokens)))
    ];
    if (typeof input.durationS === 'number' && Number.isFinite(input.durationS) && input.durationS > 0) {
      args.push('--duration-s', String(input.durationS));
    }
    if (input.gpuId && /^[A-Za-z0-9._-]{1,64}$/.test(input.gpuId.trim())) {
      args.push('--gpu', input.gpuId.trim());
    }
    if (typeof input.batchSize === 'number' && Number.isFinite(input.batchSize) && input.batchSize >= 1) {
      args.push('--batch-size', String(Math.round(input.batchSize)));
    }
    if (typeof input.tp === 'number' && Number.isFinite(input.tp) && input.tp >= 1) {
      args.push('--tp', String(Math.round(input.tp)));
    }
    if (typeof input.dtypeBytes === 'number' && Number.isFinite(input.dtypeBytes) && input.dtypeBytes > 0) {
      args.push('--dtype-bytes', String(input.dtypeBytes));
    }
    if (typeof input.pue === 'number' && Number.isFinite(input.pue) && input.pue >= 1.0) {
      args.push('--pue', String(input.pue));
    }
    if (input.zone && /^[A-Za-z0-9_-]{1,16}$/.test(input.zone.trim())) {
      args.push('--zone', input.zone.trim());
    }

    const coreSrc = path.resolve(process.cwd(), 'casualwatt_core', 'src');
    const py = await resolvePythonCommand();
    const { stdout } = await execFileAsync(py.cmd, [...py.prefixArgs, ...args], {
      cwd: process.cwd(),
      timeout: 5_000,
      maxBuffer: 256 * 1024,
      env: buildPythonChildEnv({ PYTHONPATH: coreSrc })
    });
    return JSON.parse(stdout.trim() || '{}') as Record<string, unknown>;
  }

  app.post('/api/cloud/estimate', async (req: Request, res: Response) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const providerRaw = typeof body.provider === 'string' ? body.provider.trim() : '';
    const modelRaw = typeof body.model === 'string'
      ? body.model.trim()
      : typeof body.modelName === 'string'
        ? body.modelName.trim()
        : '';

    if (!providerRaw || !/^[A-Za-z0-9._-]{1,64}$/.test(providerRaw)) {
      res.status(400).json({ error_code: 'invalid_provider', message: 'Valid provider id is required.' });
      return;
    }
    if (!modelRaw || !/^[A-Za-z0-9._:/-]{1,160}$/.test(modelRaw)) {
      res.status(400).json({ error_code: 'invalid_model', message: 'Valid model identifier is required.' });
      return;
    }

    const promptTokens = Number(body.promptTokens ?? body.prompt_tokens ?? 0);
    const completionTokens = Number(body.completionTokens ?? body.completion_tokens ?? 0);
    if (!Number.isFinite(promptTokens) || promptTokens < 0 || !Number.isFinite(completionTokens) || completionTokens < 0) {
      res.status(400).json({ error_code: 'invalid_tokens', message: 'Token counts must be non-negative finite numbers.' });
      return;
    }

    const durationSRaw = body.durationS ?? body.duration_s ?? (typeof body.latencyMs === 'number' ? body.latencyMs / 1000 : null);
    const durationS = typeof durationSRaw === 'number' && Number.isFinite(durationSRaw) && durationSRaw > 0 ? durationSRaw : null;

    try {
      const estimate = await runPythonCloudEstimate({
        provider: providerRaw,
        model: modelRaw,
        promptTokens: Math.min(10_000_000, promptTokens),
        completionTokens: Math.min(10_000_000, completionTokens),
        durationS,
        gpuId: typeof (body.gpuId ?? body.gpu_id) === 'string' ? String(body.gpuId ?? body.gpu_id) : null,
        batchSize: typeof (body.batchSize ?? body.batch_size) === 'number' ? Number(body.batchSize ?? body.batch_size) : 1,
        tp: typeof body.tp === 'number' ? body.tp : null,
        dtypeBytes: typeof (body.dtypeBytes ?? body.dtype_bytes) === 'number' ? Number(body.dtypeBytes ?? body.dtype_bytes) : null,
        pue: typeof body.pue === 'number' ? body.pue : null,
        zone: typeof (body.zone ?? body.electricityMixZone) === 'string' ? String(body.zone ?? body.electricityMixZone) : 'WOR'
      });
      res.json(estimate);
    } catch (err) {
      res.status(500).json({
        status: 'UNAVAILABLE',
        tier: 'tier_5_unavailable',
        unavailable_reason: err instanceof Error ? err.message : 'Python cloud estimator execution failed'
      });
    }
  });

  app.post('/api/cloud/generate', async (req: Request, res: Response) => {
    if (!requireOptionalApiToken(req, res)) return;
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const providerRaw = body.provider;
    if (!isCloudProviderId(providerRaw)) {
      res.status(400).json({ error_code: 'invalid_provider', message: 'Unsupported cloud provider id.' });
      return;
    }

    const spec = ALLOWLISTED_PROVIDERS[providerRaw];
    if (spec.capability === 'video_impacts') {
      res.status(400).json({
        error_code: 'video_provider_analytical_only',
        provider: spec.id,
        message: `Provider "${spec.id}" belongs to EcoLogits video_impacts analytical modelling (C5) and does not expose text chat completions.`
      });
      return;
    }

    const prompt = typeof body.prompt === 'string' ? body.prompt : '';
    if (!prompt.trim() || prompt.length > 64_000) {
      res.status(400).json({ error_code: 'invalid_prompt', message: 'Prompt must be non-empty and under 64,000 characters.' });
      return;
    }

    const safeModel = resolveValidatedCloudModel(spec, body.model);
    const maxOutputTokens = typeof body.maxTokens === 'number' && Number.isFinite(body.maxTokens)
      ? Math.min(4096, Math.max(16, Math.round(body.maxTokens)))
      : 512;
    const temperature = typeof body.temperature === 'number' && Number.isFinite(body.temperature)
      ? Math.min(2.0, Math.max(0.0, body.temperature))
      : 0.2;

    const cfg = getProviderConfig(spec);
    if (!cfg.configured || !cfg.apiKey) {
      const envDesc = spec.endpointEnvVar ? `${spec.envVar} and valid ${spec.endpointEnvVar}` : spec.envVar;
      res.status(503).json({
        error_code: 'provider_key_missing',
        provider: spec.id,
        envVar: envDesc,
        message: `Server environment configuration (${envDesc}) is missing or invalid.`
      });
      return;
    }

    try {
      const output = await callCloudUpstream({
        provider: spec.id as Exclude<CloudProviderId, 'bytedance' | 'kling_ai' | 'runway'>,
        model: safeModel,
        prompt,
        maxOutputTokens,
        temperature,
        apiKey: cfg.apiKey,
        endpointUrl: cfg.endpointUrl
      });
      let cloudEnergyEstimate: Record<string, unknown> | null = null;
      try {
        cloudEnergyEstimate = await runPythonCloudEstimate({
          provider: spec.id,
          model: safeModel,
          promptTokens: output.promptTokens,
          completionTokens: output.completionTokens,
          durationS: output.latencyMs / 1000,
          gpuId: typeof body.gpuId === 'string' ? body.gpuId : null,
          batchSize: typeof body.batchSize === 'number' ? body.batchSize : 1,
          pue: typeof body.pue === 'number' ? body.pue : null,
          zone: typeof body.zone === 'string' ? body.zone : 'WOR'
        });
      } catch {
        cloudEnergyEstimate = null;
      }
      res.json({
        provider: spec.id,
        model: output.resolvedModel,
        text: output.text,
        promptTokens: output.promptTokens,
        completionTokens: output.completionTokens,
        totalTokens: output.promptTokens + output.completionTokens,
        latencyMs: output.latencyMs,
        requestBytes: output.requestBytes,
        responseBytes: output.responseBytes,
        timing: output.timing,
        httpByteAttribution: output.httpByteAttribution,
        cloudEnergyEstimate
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Cloud generation failed';
      const isKeyError = /API_KEY_INVALID|invalid api key|incorrect api key|unauthorized|authentication/i.test(message);
      res.status(isKeyError ? 503 : 502).json({
        error_code: isKeyError ? 'provider_key_invalid' : 'cloud_upstream_error',
        provider: spec.id,
        message
      });
    }
  });

  app.post('/api/cloud/generate-stream', async (req: Request, res: Response) => {
    if (!requireOptionalApiToken(req, res)) return;
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const providerRaw = body.provider;
    if (!isCloudProviderId(providerRaw)) {
      res.status(400).json({ error_code: 'invalid_provider', message: 'Unsupported cloud provider id.' });
      return;
    }

    const spec = ALLOWLISTED_PROVIDERS[providerRaw];
    if (spec.capability === 'video_impacts') {
      res.status(400).json({
        error_code: 'video_provider_analytical_only',
        provider: spec.id,
        message: `Provider "${spec.id}" belongs to EcoLogits video_impacts analytical modelling (C5) and does not expose text chat completions.`
      });
      return;
    }

    const prompt = typeof body.prompt === 'string' ? body.prompt : '';
    if (!prompt.trim() || prompt.length > 64_000) {
      res.status(400).json({ error_code: 'invalid_prompt', message: 'Prompt must be non-empty and under 64,000 characters.' });
      return;
    }

    const safeModel = resolveValidatedCloudModel(spec, body.model);
    const maxOutputTokens = typeof body.maxTokens === 'number' && Number.isFinite(body.maxTokens)
      ? Math.min(4096, Math.max(16, Math.round(body.maxTokens)))
      : 512;
    const temperature = typeof body.temperature === 'number' && Number.isFinite(body.temperature)
      ? Math.min(2.0, Math.max(0.0, body.temperature))
      : 0.2;

    const cfg = getProviderConfig(spec);
    if (!cfg.configured || !cfg.apiKey) {
      const envDesc = spec.endpointEnvVar ? `${spec.envVar} and valid ${spec.endpointEnvVar}` : spec.envVar;
      res.status(503).json({
        error_code: 'provider_key_missing',
        provider: spec.id,
        envVar: envDesc,
        message: `Server environment configuration (${envDesc}) is missing or invalid.`
      });
      return;
    }

    let sseStarted = false;
    const startSse = () => {
      if (sseStarted) return;
      sseStarted = true;
      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();
    };
    const writeSse = (event: string, payload: unknown) => {
      startSse();
      res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    try {
      const output = await streamCloudUpstream({
        provider: spec.id as Exclude<CloudProviderId, 'bytedance' | 'kling_ai' | 'runway'>,
        model: safeModel,
        prompt,
        maxOutputTokens,
        temperature,
        apiKey: cfg.apiKey,
        endpointUrl: cfg.endpointUrl,
        onMeta: (meta) => {
          writeSse('meta', { provider: spec.id, ...meta });
        },
        onDelta: (deltaText, ttftE2eMs) => {
          writeSse('delta', { text: deltaText, ttftE2eMs });
        }
      });

      let cloudEnergyEstimate: Record<string, unknown> | null = null;
      try {
        cloudEnergyEstimate = await runPythonCloudEstimate({
          provider: spec.id,
          model: safeModel,
          promptTokens: output.promptTokens,
          completionTokens: output.completionTokens,
          durationS: output.latencyMs / 1000,
          gpuId: typeof body.gpuId === 'string' ? body.gpuId : null,
          batchSize: typeof body.batchSize === 'number' ? body.batchSize : 1,
          pue: typeof body.pue === 'number' ? body.pue : null,
          zone: typeof body.zone === 'string' ? body.zone : 'WOR'
        });
      } catch {
        cloudEnergyEstimate = null;
      }

      writeSse('done', {
        provider: spec.id,
        model: output.resolvedModel,
        text: output.text,
        promptTokens: output.promptTokens,
        completionTokens: output.completionTokens,
        totalTokens: output.promptTokens + output.completionTokens,
        latencyMs: output.latencyMs,
        requestBytes: output.requestBytes,
        responseBytes: output.responseBytes,
        timing: output.timing,
        httpByteAttribution: output.httpByteAttribution,
        cloudEnergyEstimate
      });
      res.end();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Cloud streaming failed';
      const isKeyError = /API_KEY_INVALID|invalid api key|incorrect api key|unauthorized|authentication/i.test(message);
      if (!sseStarted) {
        res.status(isKeyError ? 503 : 502).json({
          error_code: isKeyError ? 'provider_key_invalid' : 'cloud_upstream_error',
          provider: spec.id,
          message
        });
      } else {
        writeSse('error', {
          error_code: isKeyError ? 'provider_key_invalid' : 'cloud_upstream_error',
          provider: spec.id,
          message
        });
        res.end();
      }
    }
  });

  app.get('/api/results', async (_req: Request, res: Response) => {
    try {
      await fs.mkdir(RESULTS_BASE_DIR, { recursive: true });
      const dirEntries = await fs.readdir(RESULTS_BASE_DIR, { withFileTypes: true });
      const jsonFiles = dirEntries.filter((d) => d.isFile() && d.name.endsWith('.json'));

      const summaries = await Promise.all(
        jsonFiles.map(async (entry) => {
          const stem = entry.name.slice(0, -5);
          try {
            const fullPath = getSafeResultPath(stem, '.json');
            const [stat, content] = await Promise.all([
              fs.stat(fullPath),
              fs.readFile(fullPath, 'utf8')
            ]);
            const parsed = JSON.parse(content) as Record<string, unknown>;
            return {
              fileId: stem,
              fileName: entry.name,
              savedAtUtc: String(parsed.savedAtUtc || parsed.wallTimeUtc || stat.mtime.toISOString()),
              reportKind: String(parsed.reportKind || (Array.isArray(parsed.candidates) ? 'comparison' : Array.isArray(parsed.runs) ? 'batch' : 'single_run')),
              title: String(parsed.title || parsed.modelName || stem),
              modelName: typeof parsed.modelName === 'string' ? parsed.modelName : undefined,
              qualityBadge: typeof parsed.qualityBadge === 'string' ? parsed.qualityBadge : undefined,
              rawStatus: typeof parsed.rawStatus === 'string' ? parsed.rawStatus : (typeof parsed.qualityStatus === 'string' ? parsed.qualityStatus : undefined),
              sizeBytes: stat.size,
              mtimeMs: stat.mtimeMs
            };
          } catch {
            return null;
          }
        })
      );

      const docsResultsDir = path.resolve(process.cwd(), 'docs', 'results');
      let genSummaries: Array<NonNullable<(typeof summaries)[number]>> = [];
      try {
        const docsEntries = await fs.readdir(docsResultsDir, { withFileTypes: true });
        const genFiles = docsEntries.filter(
          (d) => d.isFile() && /^ncas_gen_[a-zA-Z0-9._-]+\.json$/.test(d.name)
        );
        const mappedGen = await Promise.all(
          genFiles.map(async (entry) => {
            const stem = entry.name.slice(0, -5);
            try {
              const fullPath = path.resolve(docsResultsDir, entry.name);
              if (!fullPath.startsWith(docsResultsDir + path.sep)) return null;
              const [stat, content] = await Promise.all([
                fs.stat(fullPath),
                fs.readFile(fullPath, 'utf8')
              ]);
              const parsed = JSON.parse(content) as Record<string, unknown>;
              const suiteId = String(parsed.suiteId || parsed.suiteType || 'ncas_gen');
              const model = String(parsed.model || '');
              const split = String(parsed.split || '');
              return {
                fileId: stem,
                fileName: entry.name,
                savedAtUtc: String(parsed.savedAtUtc || stat.mtime.toISOString()),
                reportKind: 'ncas_generalization',
                title: `${suiteId}${model ? ` · ${model}` : ''}${split ? ` (${split})` : ''}`,
                modelName: model || undefined,
                qualityBadge: undefined,
                rawStatus: undefined,
                sizeBytes: stat.size,
                mtimeMs: stat.mtimeMs
              };
            } catch {
              return null;
            }
          })
        );
        genSummaries = mappedGen.filter((item): item is NonNullable<typeof item> => item !== null);
      } catch {
        // docs/results may not exist yet
      }

      const clean = [...summaries, ...genSummaries]
        .filter((item): item is NonNullable<typeof item> => item !== null)
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .map(({ mtimeMs: _omit, ...rest }) => rest);

      res.json({ results: clean, storageDir: 'casualwatt_v2_runs/ui_results' });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list results' });
    }
  });

  app.post('/api/results', async (req: Request, res: Response) => {
    if (!requireOptionalApiToken(req, res)) return;
    try {
      const payload = req.body;
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        res.status(400).json({ error: 'Request body must be a JSON object.' });
        return;
      }

      const rawObj = payload as Record<string, unknown>;
      const fileId = sanitizeFileId(rawObj.fileId || rawObj.experimentId || rawObj.runId || rawObj.id);
      const savedAtUtc = new Date().toISOString();
      const enriched: Record<string, unknown> = {
        ...rawObj,
        fileId,
        savedAtUtc
      };

      await fs.mkdir(RESULTS_BASE_DIR, { recursive: true });
      const jsonPath = getSafeResultPath(fileId, '.json');
      const csvPath = getSafeResultPath(fileId, '.csv');

      const csvContent = jsonToCanonicalCsv(enriched);
      await Promise.all([
        fs.writeFile(jsonPath, JSON.stringify(enriched, null, 2), 'utf8'),
        fs.writeFile(csvPath, csvContent, 'utf8')
      ]);

      res.status(201).json({
        fileId,
        fileName: `${fileId}.json`,
        csvFileName: `${fileId}.csv`,
        savedAtUtc,
        storageDir: 'casualwatt_v2_runs/ui_results'
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save result' });
    }
  });

  const resolveResultJsonPath = async (fileId: string): Promise<string> => {
    const primary = getSafeResultPath(fileId, '.json');
    try {
      await fs.access(primary);
      return primary;
    } catch {
      if (/^ncas_gen_[a-zA-Z0-9._-]+$/.test(fileId)) {
        const docsDir = path.resolve(process.cwd(), 'docs', 'results');
        const alt = path.resolve(docsDir, `${fileId}.json`);
        if (alt.startsWith(docsDir + path.sep)) {
          await fs.access(alt);
          return alt;
        }
      }
      throw new Error('Result file not found');
    }
  };

  app.get('/api/results/:id', async (req: Request, res: Response) => {
    try {
      const fileId = String(req.params.id || '');
      const target = await resolveResultJsonPath(fileId);
      const content = await fs.readFile(target, 'utf8');
      res.type('application/json').send(content);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Not found';
      res.status(msg.includes('Invalid') || msg.includes('escapes') ? 400 : 404).json({ error: msg });
    }
  });

  app.get('/api/results/:id/csv', async (req: Request, res: Response) => {
    try {
      const fileId = String(req.params.id || '');
      const csvTarget = getSafeResultPath(fileId, '.csv');
      try {
        const csvData = await fs.readFile(csvTarget, 'utf8');
        res.setHeader('Content-Disposition', `attachment; filename="${fileId}.csv"`);
        res.type('text/csv; charset=utf-8').send(csvData);
      } catch {
        const jsonTarget = await resolveResultJsonPath(fileId);
        const jsonData = JSON.parse(await fs.readFile(jsonTarget, 'utf8')) as Record<string, unknown>;
        const generated = jsonToCanonicalCsv(jsonData);
        res.setHeader('Content-Disposition', `attachment; filename="${fileId}.csv"`);
        res.type('text/csv; charset=utf-8').send(generated);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Not found';
      res.status(msg.includes('Invalid') || msg.includes('escapes') ? 400 : 404).json({ error: msg });
    }
  });

  app.get('/api/campaigns', async (_req: Request, res: Response) => {
    try {
      await fs.mkdir(CAMPAIGNS_BASE_DIR, { recursive: true });
      const scanDirs: Array<{ dir: string; source: 'archive' | 'thesis_results' }> = [
        { dir: CAMPAIGNS_BASE_DIR, source: 'archive' }
      ];
      if (fsSync.existsSync(LOCAL_THESIS_RESULTS_DIR)) {
        scanDirs.push({ dir: LOCAL_THESIS_RESULTS_DIR, source: 'thesis_results' });
      }

      const items: Array<{
        fileId: string;
        fileName: string;
        source: 'archive' | 'thesis_results';
        environmentProfile: string;
        savedAtUtc: string;
        totalRuns: number;
        phaseProfilesCount: number;
        sizeBytes: number;
        mtimeMs: number;
      }> = [];

      for (const entry of scanDirs) {
        const dirEntries = await fs.readdir(entry.dir, { withFileTypes: true });
        for (const d of dirEntries) {
          if (!d.isFile() || !d.name.endsWith('.json') || d.name.endsWith('_report.json')) continue;
          const stem = d.name.slice(0, -5);
          if (!SAFE_ID_REGEX.test(stem)) continue;
          try {
            const fullPath = getSafeCampaignPath(stem, entry.dir);
            const [stat, content] = await Promise.all([fs.stat(fullPath), fs.readFile(fullPath, 'utf8')]);
            const parsed = JSON.parse(content) as Record<string, unknown>;
            const meta = (parsed.metadata && typeof parsed.metadata === 'object'
              ? (parsed.metadata as Record<string, unknown>)
              : {}) as Record<string, unknown>;
            const envProfile = String(parsed.environment_profile || meta.environment_profile || 'unknown');
            const runsArr = Array.isArray(parsed.runs) ? parsed.runs : [];
            const phaseArr = Array.isArray(parsed.phase_profiles) ? parsed.phase_profiles : [];
            items.push({
              fileId: stem,
              fileName: d.name,
              source: entry.source,
              environmentProfile: envProfile,
              savedAtUtc: String(parsed.saved_at_utc || meta.started_at_utc || stat.mtime.toISOString()),
              totalRuns: runsArr.length,
              phaseProfilesCount: phaseArr.length,
              sizeBytes: stat.size,
              mtimeMs: stat.mtimeMs
            });
          } catch {
            // Skip unreadable JSON
          }
        }
      }

      items.sort((a, b) => b.mtimeMs - a.mtimeMs);
      res.json({
        campaigns: items.map(({ mtimeMs: _omit, ...rest }) => rest),
        storageDir: 'casualwatt_v2_runs/thesis_campaigns'
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to list campaigns' });
    }
  });

  app.post('/api/campaigns', async (req: Request, res: Response) => {
    if (!requireOptionalApiToken(req, res)) return;
    try {
      const payload = req.body;
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        res.status(400).json({ error: 'Campaign payload must be a JSON object.' });
        return;
      }
      const rawObj = payload as Record<string, unknown>;
      const fileId = sanitizeFileId(rawObj.fileId || rawObj.campaignId || `thesis_campaign_${Date.now()}`);
      const savedAtUtc = new Date().toISOString();
      const enriched: Record<string, unknown> = {
        ...rawObj,
        fileId,
        saved_at_utc: rawObj.saved_at_utc || savedAtUtc
      };
      await fs.mkdir(CAMPAIGNS_BASE_DIR, { recursive: true });
      const target = getSafeCampaignPath(fileId, CAMPAIGNS_BASE_DIR);
      await fs.writeFile(target, JSON.stringify(enriched, null, 2), 'utf8');
      res.status(201).json({
        fileId,
        fileName: `${fileId}.json`,
        savedAtUtc,
        storageDir: 'casualwatt_v2_runs/thesis_campaigns'
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save campaign' });
    }
  });

  app.get('/api/campaigns/:id', async (req: Request, res: Response) => {
    try {
      const fileId = String(req.params.id || '');
      const source = String(req.query.source || 'archive');
      const baseDir =
        source === 'thesis_results' && fsSync.existsSync(LOCAL_THESIS_RESULTS_DIR)
          ? LOCAL_THESIS_RESULTS_DIR
          : CAMPAIGNS_BASE_DIR;
      const target = getSafeCampaignPath(fileId, baseDir);
      const content = await fs.readFile(target, 'utf8');
      res.type('application/json').send(content);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Not found';
      res.status(msg.includes('Invalid') || msg.includes('escapes') ? 400 : 404).json({ error: msg });
    }
  });

  registerMudilabRoutes(app, {
    generateText: async ({ provider, model, prompt, maxOutputTokens, temperature }) => {
      if (!isCloudProviderId(provider)) {
        throw new Error(`Unsupported cloud provider: ${provider}`);
      }
      const spec = ALLOWLISTED_PROVIDERS[provider];
      if (spec.capability === 'video_impacts') {
        throw new Error(`Provider ${provider} does not support text completions.`);
      }
      const cfg = getProviderConfig(spec);
      if (!cfg.configured || !cfg.apiKey) {
        throw new Error(`Missing server API key (${spec.envVar}) for provider ${provider}.`);
      }
      const safeModel = resolveValidatedCloudModel(spec, model);
      const out = await callCloudUpstream({
        provider: spec.id as Exclude<CloudProviderId, 'bytedance' | 'kling_ai' | 'runway'>,
        model: safeModel,
        prompt,
        maxOutputTokens: maxOutputTokens ?? 512,
        temperature: temperature ?? 0,
        apiKey: cfg.apiKey,
        endpointUrl: cfg.endpointUrl
      });
      return {
        text: out.text,
        promptTokens: out.promptTokens,
        completionTokens: out.completionTokens,
        latencyMs: out.latencyMs,
        resolvedModel: out.resolvedModel
      };
    },
    estimateCloudEnergy: async ({ provider, model, promptTokens, completionTokens, durationS }) => {
      try {
        return await runPythonCloudEstimate({
          provider,
          model,
          promptTokens,
          completionTokens,
          durationS,
          gpuId: null,
          batchSize: 1,
          pue: null,
          zone: 'WOR'
        });
      } catch {
        return null;
      }
    },
    getBridgeUrl: () => {
      const { targetUrl } = resolveValidatedBridgeTarget();
      return targetUrl || null;
    }
  });

  registerGeneralizationRoutes(app, {
    getBridgeUrl: () => {
      const { targetUrl } = resolveValidatedBridgeTarget();
      return targetUrl || null;
    }
  });

  registerThesisAuditRoutes(app);

  app.get(['/api/download/docs', '/CasualWatt_Docs_Completa.zip'], (_req: Request, res: Response) => {
    const zipPath = path.resolve(process.cwd(), 'CasualWatt_Docs_Completa.zip');
    if (!fsSync.existsSync(zipPath)) {
      res.status(404).json({ error: 'Archivio documentazione non trovato.' });
      return;
    }
    res.download(zipPath, 'CasualWatt_Docs_Completa.zip');
  });

  app.get(['/api/download/tesi-latex', '/CasualWatt_Tesi_LaTeX.zip'], (_req: Request, res: Response) => {
    const zipPath = path.resolve(process.cwd(), 'CasualWatt_Tesi_LaTeX.zip');
    if (!fsSync.existsSync(zipPath)) {
      res.status(404).json({ error: 'Archivio LaTeX della tesi non trovato.' });
      return;
    }
    res.download(zipPath, 'CasualWatt_Tesi_LaTeX.zip');
  });

  app.get(['/api/download/project', '/CasualWatt_Consegna_Progetto.zip'], (_req: Request, res: Response) => {
    const zipPath = path.resolve(process.cwd(), 'CasualWatt_Consegna_Progetto.zip');
    if (!fsSync.existsSync(zipPath)) {
      res.status(404).json({ error: 'Archivio progetto non trovato.' });
      return;
    }
    res.download(zipPath, 'CasualWatt_Consegna_Progetto.zip');
  });

  app.get(['/api/download/pdf/tesi', '/main_tesi.pdf'], (_req: Request, res: Response) => {
    const pdfPath = path.resolve(process.cwd(), 'docs', 'main_tesi.pdf');
    if (!fsSync.existsSync(pdfPath)) {
      res.status(404).json({ error: 'PDF della tesi non trovato.' });
      return;
    }
    res.download(pdfPath, 'CasualWatt_Tesi_Completa.pdf');
  });

  app.get(['/api/download/pdf/presentazione', '/Presentazione_Una_Pagina_CasualWatt_NCAS.pdf'], (_req: Request, res: Response) => {
    const pdfPath = path.resolve(process.cwd(), 'docs', 'Presentazione_Una_Pagina_CasualWatt_NCAS.pdf');
    if (!fsSync.existsSync(pdfPath)) {
      res.status(404).json({ error: 'PDF della presentazione non trovato.' });
      return;
    }
    res.download(pdfPath, 'Presentazione_Una_Pagina_CasualWatt_NCAS.pdf');
  });

  app.get(['/api/download/pdf/relazione-ncas', '/Relazione_Completa_NCAS_Tesi.pdf'], (_req: Request, res: Response) => {
    const pdfPath = path.resolve(process.cwd(), 'docs', 'ncas_relazione', 'Relazione_Completa_NCAS_Tesi.pdf');
    if (!fsSync.existsSync(pdfPath)) {
      res.status(404).json({ error: 'PDF della relazione NCAS non trovato.' });
      return;
    }
    res.download(pdfPath, 'Relazione_Completa_NCAS_Tesi.pdf');
  });

  // Never fall through unmatched /api/* routes into Vite middleware or the SPA fallback.
  app.use('/api', (req: Request, res: Response) => {
    res.status(404).json({ error: `API endpoint not found: ${req.method} ${req.originalUrl}` });
  });

  const skipVite = ['true', '1'].includes((process.env.CASUALWATT_SKIP_VITE ?? '').trim().toLowerCase());
  if (skipVite) {
    // Headless API-only mode (used by CI contract tests for fast, deterministic cross-platform boot)
  } else if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, proxy: undefined },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.use((_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(netCfg.port, netCfg.host, () => {
    if (netCfg.host === '0.0.0.0' || netCfg.host === '::') {
      console.log(
        `CasualWatt server listening on ${netCfg.host}:${netCfg.port} [${netCfg.bindOrigin}] (all interfaces; connect locally via http://127.0.0.1:${netCfg.port})`
      );
    } else {
      console.log(`CasualWatt server listening on http://${netCfg.host}:${netCfg.port} [${netCfg.bindOrigin}]`);
    }

    const autoStartRaw = (process.env.CASUALWATT_AUTO_START_BRIDGE ?? 'true').trim().toLowerCase();
    if (autoStartRaw !== 'false' && autoStartRaw !== '0') {
      void ensureSensorBridgeRunning().then((bridgeRes) => {
        if (bridgeRes.ok) {
          const modeLabel = bridgeRes.alreadyRunning
            ? 'detected running'
            : `auto-started (pid ${bridgeRes.pid ?? 'n/a'})`;
          console.log(`CasualWatt Sensor Bridge ${modeLabel} at ${bridgeRes.targetUrl}`);
        } else if (bridgeRes.error) {
          console.warn(`CasualWatt Sensor Bridge auto-start skipped: ${bridgeRes.error}`);
        }
      });
    }

    const autoStartOllamaRaw = (process.env.CASUALWATT_AUTO_START_OLLAMA ?? 'true').trim().toLowerCase();
    if (autoStartOllamaRaw !== 'false' && autoStartOllamaRaw !== '0') {
      void ensureOllamaRunning().then((ollamaRes) => {
        if (ollamaRes.ok) {
          const modeLabel = ollamaRes.alreadyRunning
            ? 'detected running'
            : `auto-started (pid ${ollamaRes.pid ?? 'n/a'})`;
          console.log(
            `CasualWatt Ollama ${modeLabel} at ${ollamaRes.targetUrl}${ollamaRes.version ? ` (v${ollamaRes.version})` : ''}`
          );
        } else if (ollamaRes.error) {
          console.warn(`CasualWatt Ollama auto-start skipped: ${ollamaRes.error}`);
        }
      });
    }
  });
}

startServer().catch((err) => {
  console.error('Failed to start CasualWatt server:', err);
  process.exit(1);
});
