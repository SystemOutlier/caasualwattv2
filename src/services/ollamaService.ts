import {
  OllamaModelInfo,
  HardwareProfile,
  QuantizationLevel,
  CarbonGridRegion,
  BenchmarkResult,
  BaselineProtocolId,
  ExecutionEnvironmentMode,
  ExecutionMode,
  SafetyControlMode,
  ServerNetworkInfo,
  RawSample,
  EnergyDomain,
  ExperimentProtocolRecord,
  RawQualityStatus,
  BridgeCapabilityInfo,
  QuiescenceReport,
  CloudProviderId,
  CloudProviderInfo,
  SavedResultSummary,
  HostHardwareDetection,
  NetworkPowerModelParams,
  NetworkProfileId,
  UncertaintySemantics,
  CloudTimingBreakdown,
  HttpByteAttribution,
  InferencePhase,
  PhaseBreakdownSummary,
  QualityGatePreset,
  QualityGateThresholds
} from '../types';
import {
  buildModelledPhaseBreakdown,
  calculateBenchmarkMetrics,
  calculatePowerDrawWatts,
  computeEd2pJS2,
  computeEdpJS,
  computeJoulesPerOutputToken,
  computeJoulesPerTotalToken,
  DEFAULT_NETWORK_PROFILE_ID,
  estimateTokenSpeed,
  evaluateBaselineSession,
  estimateNetworkTransferEnergy,
  mapRawStatusToUiBadge,
  normalizeBridgePhaseBreakdown,
  normalizeRawQualityStatus,
  resolvePresetGateThresholds
} from '../utils/energyCalculator';

export interface StreamProgressCallback {
  onToken: (token: string, accumulated: string) => void;
  onPowerTick: (watts: number, tokensSoFar: number, elapsedMs: number) => void;
  onPhaseChange: (
    phase: 'idle' | 'baseline_pre' | 'cold_load' | 'warmup' | 'prefilling' | 'decoding' | 'teardown' | 'baseline_post' | 'completed'
  ) => void;
}

export interface InstalledOllamaTag {
  name: string;
  size: number;
  parameterSize?: string;
  quantization?: string;
  family?: string;
}

export class OllamaService {
  private static defaultHost = 'http://localhost:11434';
  private static defaultBridgeHost = '/api/bridge';

  static async fetchNetworkInfo(): Promise<ServerNetworkInfo | null> {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1800);
      const res = await fetch('/api/system/network-info', { signal: controller.signal });
      clearTimeout(timeoutId);
      if (!res.ok) return null;
      const parsed = await this.parseJsonResponse<ServerNetworkInfo>(res);
      return parsed.okJson && parsed.data ? parsed.data : null;
    } catch {
      return null;
    }
  }

  /**
   * Tests connection to local Ollama instance and parses installed models from /api/tags
   */
  static async checkConnection(host: string = this.defaultHost): Promise<{
    ok: boolean;
    version?: string;
    models: string[];
    modelDetails: InstalledOllamaTag[];
    error?: string;
  }> {
    const cleanHost = host.replace(/\/$/, '');
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2500);

      const [verRes, tagsRes] = await Promise.allSettled([
        fetch(`${cleanHost}/api/version`, { signal: controller.signal }),
        fetch(`${cleanHost}/api/tags`, { signal: controller.signal })
      ]);

      clearTimeout(timeoutId);

      let version: string | undefined;
      let models: string[] = [];
      let modelDetails: InstalledOllamaTag[] = [];

      if (verRes.status === 'fulfilled' && verRes.value.ok) {
        const verData = await verRes.value.json();
        version = verData.version;
      }

      if (tagsRes.status === 'fulfilled' && tagsRes.value.ok) {
        const tagsData = await tagsRes.value.json();
        if (Array.isArray(tagsData.models)) {
          models = tagsData.models.map((m: any) => m.name || m.model);
          modelDetails = tagsData.models.map((m: any) => ({
            name: m.name || m.model,
            size: typeof m.size === 'number' ? m.size : 0,
            parameterSize: m.details?.parameter_size,
            quantization: m.details?.quantization_level,
            family: m.details?.family
          }));
        }
      }

      const ok =
        (verRes.status === 'fulfilled' && verRes.value.ok) ||
        (tagsRes.status === 'fulfilled' && tagsRes.value.ok);

      return {
        ok,
        version: version || (ok ? 'v0.5.x' : undefined),
        models,
        modelDetails,
        error: ok ? undefined : 'Connection failed. Ensure Ollama is running with OLLAMA_ORIGINS="*".'
      };
    } catch (err: any) {
      return {
        ok: false,
        models: [],
        modelDetails: [],
        error: err.name === 'AbortError' ? 'Connection timed out.' : err.message || 'Network error'
      };
    }
  }

  static async getOllamaStatus(): Promise<{
    running: boolean;
    managedByServer?: boolean;
    pid?: number | null;
    targetUrl?: string | null;
    binaryFound?: boolean;
    binaryVersion?: string | null;
    version?: string | null;
    modelCount?: number | null;
    lastCode?: string | null;
    lastError?: string | null;
    lastSuggestion?: string | null;
  } | null> {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2000);
      const res = await fetch('/api/ollama/status', { signal: controller.signal });
      clearTimeout(timeoutId);
      if (!res.ok) return null;
      const parsed = await this.parseJsonResponse<{
        running: boolean;
        managedByServer?: boolean;
        pid?: number | null;
        targetUrl?: string | null;
        binaryFound?: boolean;
        binaryVersion?: string | null;
        version?: string | null;
        modelCount?: number | null;
        lastCode?: string | null;
        lastError?: string | null;
        lastSuggestion?: string | null;
      }>(res);
      return parsed.okJson && parsed.data ? parsed.data : null;
    } catch {
      return null;
    }
  }

  static async startOllama(): Promise<{
    ok: boolean;
    running: boolean;
    started?: boolean;
    alreadyRunning?: boolean;
    managedByServer?: boolean;
    pid?: number | null;
    binaryFound?: boolean;
    version?: string | null;
    modelCount?: number;
    code?: string;
    error?: string;
    suggestion?: string;
  }> {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 9500);
      const res = await fetch('/api/ollama/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
        signal: controller.signal
      });
      clearTimeout(timeoutId);
      const parsed = await this.parseJsonResponse<{
        ok?: boolean;
        running?: boolean;
        started?: boolean;
        alreadyRunning?: boolean;
        managedByServer?: boolean;
        pid?: number | null;
        binaryFound?: boolean;
        version?: string | null;
        modelCount?: number;
        code?: string;
        error?: string;
        suggestion?: string;
      }>(res);
      if (!parsed.okJson || !parsed.data) {
        return { ok: false, running: false, error: `HTTP ${res.status}` };
      }
      return {
        ok: Boolean(parsed.data.ok && parsed.data.running),
        running: Boolean(parsed.data.running),
        started: parsed.data.started,
        alreadyRunning: parsed.data.alreadyRunning,
        managedByServer: parsed.data.managedByServer,
        pid: parsed.data.pid ?? null,
        binaryFound: parsed.data.binaryFound,
        version: parsed.data.version ?? null,
        modelCount: parsed.data.modelCount,
        code: parsed.data.code,
        error: parsed.data.error,
        suggestion: parsed.data.suggestion
      };
    } catch (err: any) {
      return {
        ok: false,
        running: false,
        error: err?.name === 'AbortError' ? 'Timed out starting Ollama.' : err?.message || 'Network error'
      };
    }
  }

  static async getLlamaServerStatus(port?: number): Promise<{
    running: boolean;
    loading: boolean;
    managedByServer: boolean;
    pid: number | null;
    targetUrl: string;
    model: string;
    activeModel: string | null;
    port: number;
    ctxSize: number;
    ngl: number;
    startedAt: string | null;
    lastCode: string | null;
    lastError: string | null;
    lastSuggestion: string | null;
  } | null> {
    try {
      const qs = typeof port === 'number' && Number.isInteger(port) ? `?port=${port}` : '';
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3000);
      const res = await fetch(`/api/llama-server/status${qs}`, {
        method: 'GET',
        signal: controller.signal
      });
      clearTimeout(timeoutId);
      const parsed = await this.parseJsonResponse<any>(res);
      if (!parsed.okJson || !parsed.data) return null;
      return {
        running: Boolean(parsed.data.running),
        loading: Boolean(parsed.data.loading),
        managedByServer: Boolean(parsed.data.managedByServer),
        pid: typeof parsed.data.pid === 'number' ? parsed.data.pid : null,
        targetUrl: String(parsed.data.targetUrl || `http://127.0.0.1:${port || 8081}`),
        model: String(parsed.data.model || 'qwen3.5:4b'),
        activeModel: typeof parsed.data.activeModel === 'string' ? parsed.data.activeModel : null,
        port: Number(parsed.data.port || port || 8081),
        ctxSize: Number(parsed.data.ctxSize || 8192),
        ngl: Number(parsed.data.ngl ?? 0),
        startedAt: typeof parsed.data.startedAt === 'string' ? parsed.data.startedAt : null,
        lastCode: typeof parsed.data.lastCode === 'string' ? parsed.data.lastCode : null,
        lastError: typeof parsed.data.lastError === 'string' ? parsed.data.lastError : null,
        lastSuggestion: typeof parsed.data.lastSuggestion === 'string' ? parsed.data.lastSuggestion : null
      };
    } catch {
      return null;
    }
  }

  static async startLlamaServer(params?: {
    model?: string;
    port?: number;
    ctxSize?: number;
    ngl?: number;
  }): Promise<{
    ok: boolean;
    running: boolean;
    loading?: boolean;
    started?: boolean;
    alreadyRunning?: boolean;
    managedByServer?: boolean;
    pid?: number | null;
    targetUrl?: string;
    model?: string;
    activeModel?: string | null;
    port?: number;
    code?: string;
    error?: string;
    suggestion?: string;
  }> {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 26_000);
      const res = await fetch('/api/llama-server/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params || {}),
        signal: controller.signal
      });
      clearTimeout(timeoutId);
      const parsed = await this.parseJsonResponse<any>(res);
      if (!parsed.okJson || !parsed.data) {
        return { ok: false, running: false, error: `HTTP ${res.status}` };
      }
      return {
        ok: Boolean(parsed.data.ok),
        running: Boolean(parsed.data.running),
        loading: Boolean(parsed.data.loading),
        started: Boolean(parsed.data.started),
        alreadyRunning: Boolean(parsed.data.alreadyRunning),
        managedByServer: Boolean(parsed.data.managedByServer),
        pid: typeof parsed.data.pid === 'number' ? parsed.data.pid : null,
        targetUrl: typeof parsed.data.targetUrl === 'string' ? parsed.data.targetUrl : undefined,
        model: typeof parsed.data.model === 'string' ? parsed.data.model : undefined,
        activeModel: typeof parsed.data.activeModel === 'string' ? parsed.data.activeModel : null,
        port: typeof parsed.data.port === 'number' ? parsed.data.port : undefined,
        code: typeof parsed.data.code === 'string' ? parsed.data.code : undefined,
        error: typeof parsed.data.error === 'string' ? parsed.data.error : undefined,
        suggestion: typeof parsed.data.suggestion === 'string' ? parsed.data.suggestion : undefined
      };
    } catch (err: any) {
      return {
        ok: false,
        running: false,
        error: err?.name === 'AbortError' ? 'Timeout avvio llama-server.' : err?.message || 'Errore di rete'
      };
    }
  }

  static async stopLlamaServer(port?: number): Promise<{
    ok: boolean;
    stopped: boolean;
    running?: boolean;
    port?: number;
    error?: string;
  }> {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10_000);
      const res = await fetch('/api/llama-server/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(typeof port === 'number' ? { port } : {}),
        signal: controller.signal
      });
      clearTimeout(timeoutId);
      const parsed = await this.parseJsonResponse<{
        ok?: boolean;
        stopped?: boolean;
        running?: boolean;
        port?: number;
        error?: string;
      }>(res);
      return {
        ok: Boolean(res.ok && parsed.data?.ok),
        stopped: Boolean(parsed.data?.stopped),
        running: typeof parsed.data?.running === 'boolean' ? parsed.data.running : undefined,
        port: typeof parsed.data?.port === 'number' ? parsed.data.port : port,
        error: typeof parsed.data?.error === 'string' ? parsed.data.error : undefined
      };
    } catch (err: any) {
      return {
        ok: false,
        stopped: false,
        error: err?.name === 'AbortError' ? 'Timeout arresto llama-server.' : err?.message || 'Errore di rete'
      };
    }
  }

  static mapBridgeDomain(provider?: string, domain?: string): EnergyDomain {
    const p = (provider || '').toLowerCase();
    const d = (domain || '').toLowerCase();
    if (p.includes('rapl')) return 'host_rapl';
    if (p.includes('nvml') || p.includes('dcgm') || p.includes('amdsmi') || p.includes('amdgpu') || d.includes('gpu')) {
      return 'gpu_nvml';
    }
    if (d === 'host_emi' || d === 'host_rapl' || d === 'gpu_nvml' || d === 'external_meter') {
      return d as EnergyDomain;
    }
    return 'host_emi';
  }

  static normalizeQuiescenceReport(raw: unknown): QuiescenceReport | null {
    if (!raw || typeof raw !== 'object') return null;
    const q = raw as Record<string, unknown>;
    const acPower =
      typeof q.ac_power === 'boolean'
        ? q.ac_power
        : typeof q.on_ac_power === 'boolean'
          ? q.on_ac_power
          : null;
    const cpuBusy =
      typeof q.cpu_busy_pct === 'number' && Number.isFinite(q.cpu_busy_pct)
        ? q.cpu_busy_pct
        : typeof q.cpu_busy_percent === 'number' && Number.isFinite(q.cpu_busy_percent)
          ? q.cpu_busy_percent
          : typeof q.cpu_idle_percent === 'number' && Number.isFinite(q.cpu_idle_percent)
            ? Number((100 - q.cpu_idle_percent).toFixed(2))
            : null;
    const powerPlan =
      typeof q.active_power_plan === 'string' && q.active_power_plan
        ? q.active_power_plan
        : typeof q.active_power_scheme === 'string' && q.active_power_scheme
          ? q.active_power_scheme
          : null;
    const warnings = Array.isArray(q.warnings) ? q.warnings.map(String) : [];
    const blockers = Array.isArray(q.blockers) ? q.blockers.map(String) : [];
    const recommendedActions = Array.isArray(q.recommended_actions)
      ? q.recommended_actions.map(String)
      : undefined;

    return {
      mode: typeof q.mode === 'string' ? q.mode : 'quiet_lab',
      quiet_ready: Boolean(q.quiet_ready),
      ac_power: acPower,
      cpu_busy_pct: cpuBusy,
      active_power_plan: powerPlan,
      warnings,
      recommended_actions: recommendedActions,
      os_name: typeof q.os_name === 'string' ? q.os_name : null,
      on_ac_power: acPower,
      cpu_busy_percent: cpuBusy,
      cpu_idle_percent:
        typeof q.cpu_idle_percent === 'number' && Number.isFinite(q.cpu_idle_percent)
          ? q.cpu_idle_percent
          : cpuBusy !== null
            ? Number((100 - cpuBusy).toFixed(2))
            : null,
      active_power_scheme: powerPlan,
      blockers
    };
  }

  /**
   * Probes optional local CasualWatt Python Sensor Bridge (for real Windows EMI / Linux RAPL / NVML)
   */
  static async checkSensorBridge(bridgeHost: string = this.defaultBridgeHost): Promise<{
    ok: boolean;
    provider?: string;
    domain?: EnergyDomain;
    capabilities?: Record<string, BridgeCapabilityInfo>;
    quiescence?: QuiescenceReport | null;
  }> {
    const cleanHost = bridgeHost.replace(/\/$/, '');
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1800);
      const res = await fetch(`${cleanHost}/probe`, { signal: controller.signal });
      clearTimeout(timeoutId);
      if (!res.ok) return { ok: false };
      const data = await res.json();
      const provider = data.provider || 'python-casualwatt-v2';
      return {
        ok: Boolean(data.available),
        provider,
        domain: this.mapBridgeDomain(provider, data.domain),
        capabilities: data.capabilities && typeof data.capabilities === 'object' ? data.capabilities : undefined,
        quiescence: this.normalizeQuiescenceReport(data.quiescence)
      };
    } catch {
      return { ok: false };
    }
  }

  /**
   * Starts (if not already running) and probes the local Python Sensor Bridge via /api/bridge/start.
   */
  static async startSensorBridge(): Promise<{
    ok: boolean;
    started?: boolean;
    alreadyRunning?: boolean;
    managedByServer?: boolean;
    pid?: number | null;
    provider?: string;
    domain?: EnergyDomain;
    capabilities?: Record<string, BridgeCapabilityInfo>;
    quiescence?: QuiescenceReport | null;
    error?: string;
  }> {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8500);
      const res = await fetch('/api/bridge/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
        signal: controller.signal
      });
      clearTimeout(timeoutId);
      const parsed = await this.parseJsonResponse<{
        ok?: boolean;
        running?: boolean;
        started?: boolean;
        alreadyRunning?: boolean;
        managedByServer?: boolean;
        pid?: number | null;
        error?: string;
        probe?: {
          available?: boolean;
          provider?: string;
          domain?: string;
          capabilities?: Record<string, BridgeCapabilityInfo>;
          quiescence?: QuiescenceReport | null;
        } | null;
      }>(res);

      if (!parsed.okJson || !parsed.data) {
        return { ok: false, error: `HTTP ${res.status}` };
      }

      const data = parsed.data;
      const probe = data.probe || null;
      const provider = probe?.provider || 'python-casualwatt-v2';
      return {
        ok: Boolean(data.ok && data.running),
        started: data.started,
        alreadyRunning: data.alreadyRunning,
        managedByServer: data.managedByServer,
        pid: data.pid ?? null,
        provider,
        domain: probe ? this.mapBridgeDomain(provider, probe.domain) : undefined,
        capabilities:
          probe?.capabilities && typeof probe.capabilities === 'object' ? probe.capabilities : undefined,
        quiescence: this.normalizeQuiescenceReport(probe?.quiescence),
        error: data.error
      };
    } catch (err: any) {
      return {
        ok: false,
        error: err?.name === 'AbortError' ? 'Timed out starting Sensor Bridge.' : err?.message || 'Network error'
      };
    }
  }

  /**
   * Sends a cumulative hardware counter checkpoint marker to an active Python Sensor Bridge session.
   * Fail-safe: never aborts inference if the bridge is unreachable or times out.
   */
  private static async markBridgePhase(
    bridgeHost: string,
    sessionId: string | null,
    phase: InferencePhase,
    event: 'start' | 'end' = 'start',
    metadata?: Record<string, unknown>
  ): Promise<boolean> {
    if (!sessionId) return false;
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 1500);
      const res = await fetch(`${bridgeHost.replace(/\/$/, '')}/session/${sessionId}/mark`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phase, event, metadata: metadata || {} }),
        signal: controller.signal
      });
      clearTimeout(timeoutId);
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Explicitly evicts an Ollama model from VRAM/RAM via keep_alive=0 (used before cold_load and during teardown).
   */
  static async unloadOllamaModel(host: string, modelTag: string): Promise<boolean> {
    const cleanHost = host.replace(/\/$/, '');
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 15000);
      const res = await fetch(`${cleanHost}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: modelTag,
          prompt: '',
          stream: false,
          keep_alive: 0
        }),
        signal: controller.signal
      });
      clearTimeout(timeoutId);
      return res.ok;
    } catch {
      return false;
    }
  }

  private static async parseJsonResponse<T = Record<string, unknown>>(
    res: Response
  ): Promise<{ okJson: boolean; data: T | null; isHtml: boolean }> {
    try {
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      const rawText = await res.text();
      const trimmed = rawText.trim();
      const looksLikeHtml =
        contentType.includes('text/html') ||
        trimmed.startsWith('<!doctype') ||
        trimmed.startsWith('<!DOCTYPE') ||
        trimmed.startsWith('<html');
      if (!trimmed || looksLikeHtml) {
        return { okJson: false, data: null, isHtml: looksLikeHtml };
      }
      return { okJson: true, data: JSON.parse(trimmed) as T, isHtml: false };
    } catch {
      return { okJson: false, data: null, isHtml: false };
    }
  }

  static canOpenLocalEnvFlag = false;

  /**
   * Queries server-side cloud provider availability (never exposes API keys).
   */
  static async getCloudProviders(): Promise<CloudProviderInfo[]> {
    try {
      const res = await fetch('/api/cloud/providers');
      if (!res.ok) return [];
      const parsed = await this.parseJsonResponse<{
        providers?: CloudProviderInfo[];
        canOpenLocalEnv?: boolean;
      }>(res);
      if (parsed.okJson && parsed.data) {
        this.canOpenLocalEnvFlag = Boolean(parsed.data.canOpenLocalEnv);
        return Array.isArray(parsed.data.providers) ? parsed.data.providers : [];
      }
      return [];
    } catch {
      return [];
    }
  }

  /**
   * Asks a local desktop server (strictly localhost) to open `.env` in the OS text editor.
   * Never reads, transmits, or accepts API keys from the browser.
   */
  static async openLocalEnvFile(): Promise<{ ok: boolean; created?: boolean; error?: string }> {
    try {
      const res = await fetch('/api/cloud/open-env', {
        method: 'POST',
        headers: {
          'X-Requested-With': 'CasualWatt-UI'
        }
      });
      const parsed = await this.parseJsonResponse<{
        ok?: boolean;
        created?: boolean;
        error?: string;
      }>(res);
      if (!res.ok || !parsed.okJson || !parsed.data?.ok) {
        return {
          ok: false,
          error: parsed.data?.error || `HTTP ${res.status}`
        };
      }
      return { ok: true, created: Boolean(parsed.data.created) };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Request failed'
      };
    }
  }

  /**
   * Automatically detects hardware configuration of the host machine via `/api/system/hardware`
   * with a safe browser capability fallback if the backend endpoint is unavailable.
   */
  static async detectHostHardware(): Promise<HostHardwareDetection> {
    try {
      const res = await fetch('/api/system/hardware');
      if (res.ok) {
        const parsed = await this.parseJsonResponse<HostHardwareDetection>(res);
        if (parsed.okJson && parsed.data?.profile && parsed.data.profile.name) {
          return parsed.data;
        }
      }
    } catch {
      // Fallback to browser hardware hints
    }

    const cores = typeof navigator !== 'undefined' && navigator.hardwareConcurrency
      ? navigator.hardwareConcurrency
      : 8;
    const ramGB = typeof navigator !== 'undefined' && (navigator as any).deviceMemory
      ? Number((navigator as any).deviceMemory)
      : 16;
    const platformStr = typeof navigator !== 'undefined' ? navigator.platform || 'Unknown OS' : 'Unknown OS';

    return {
      detected: true,
      hostname: 'browser-client',
      osPlatform: platformStr,
      osArch: 'unknown',
      cpuModel: `${platformStr} (${cores} logical threads)`,
      cpuCores: cores,
      ramGB,
      gpuName: null,
      gpuVramGB: null,
      gpuPowerLimitW: null,
      source: 'browser_fallback',
      profile: {
        id: `auto-browser-${cores}c`,
        name: `${platformStr} Device (${cores} threads, ~${ramGB}GB RAM)`,
        category: 'cpu_only',
        architecture: `${platformStr} • ${cores} threads`,
        idleWatts: 25,
        maxComputeWatts: Math.min(180, 35 + cores * 5),
        memoryBandwidthGBs: 64,
        vramGB: Math.max(4, Math.round(ramGB * 0.65)),
        efficiencyCoefficient: 1.35,
        notes: 'Browser-detected host configuration fallback.'
      }
    };
  }

  private static parseParameterSizeB(
    rawParamStr?: string,
    modelName?: string,
    diskSizeBytes: number = 0
  ): { paramB: number; label: string } {
    const parseToken = (input: string): number | null => {
      const m = input.trim().match(/([\d.]+)\s*([KMBT])?/i);
      if (!m) return null;
      const val = parseFloat(m[1]);
      if (!Number.isFinite(val) || val <= 0) return null;
      const unit = (m[2] || '').toUpperCase();
      if (unit === 'M') return Number((val / 1000).toFixed(3));
      if (unit === 'K') return Number((val / 1_000_000).toFixed(4));
      if (unit === 'T') return Number((val * 1000).toFixed(2));
      if (unit === 'B') return Number(val.toFixed(3));
      return val > 250 ? Number((val / 1000).toFixed(3)) : Number(val.toFixed(3));
    };

    if (rawParamStr && rawParamStr.trim()) {
      const parsed = parseToken(rawParamStr);
      if (parsed !== null) {
        return { paramB: parsed, label: rawParamStr.trim() };
      }
    }

    if (modelName) {
      const nameMatch = modelName.match(/(?:^|[-_:\/])(\d+(?:\.\d+)?)\s*([MB])(?:$|[-_:\/])/i);
      if (nameMatch) {
        const parsed = parseToken(`${nameMatch[1]}${nameMatch[2]}`);
        if (parsed !== null) {
          return { paramB: parsed, label: `${nameMatch[1]}${nameMatch[2].toUpperCase()}` };
        }
      }
    }

    if (diskSizeBytes > 0) {
      const estimatedB = Math.max(0.1, Number(((diskSizeBytes / (1024 ** 3)) / 0.65).toFixed(2)));
      return { paramB: estimatedB, label: `~${estimatedB}B` };
    }

    return { paramB: 7.0, label: '7B' };
  }

  /**
   * Converts dynamic Ollama /api/tags entries into selectable OllamaModelInfo items
   */
  static mapInstalledModels(details: InstalledOllamaTag[]): OllamaModelInfo[] {
    return details.map((d) => {
      const { paramB, label: paramStr } = this.parseParameterSizeB(d.parameterSize, d.name, d.size);
      const memGB = d.size > 0 ? Number((d.size / (1024 ** 3)).toFixed(2)) : Number((paramB * 0.65).toFixed(2));
      const lower = d.name.toLowerCase();
      const category: OllamaModelInfo['category'] =
        lower.includes('r1') || lower.includes('phi')
          ? 'reasoning'
          : lower.includes('coder') || lower.includes('code')
            ? 'code'
            : paramB <= 3.5
              ? 'small'
              : paramB >= 30
                ? 'large'
                : 'general';

      return {
        id: `installed:${d.name}`,
        name: d.name,
        tag: d.name,
        family: d.family || d.name.split(':')[0],
        parameterSizeB: paramB,
        parameterLabel: paramStr,
        defaultQuantization: d.quantization || 'Q4_K_M',
        quantization: d.quantization,
        memorySizeGB: memGB,
        contextLength: 32768,
        description: `Installed locally on your Ollama daemon (${memGB} GB on disk, ${d.quantization || 'quantized'}).`,
        category,
        isInstalledOnOllama: true,
        diskSizeBytes: d.size
      };
    });
  }

  /**
   * Runs a full measurement session against Local Ollama or Server Cloud Proxy.
   */
  static async runInference(params: {
    prompt: string;
    model: OllamaModelInfo;
    hardware: HardwareProfile;
    quant: QuantizationLevel;
    gridRegion: CarbonGridRegion;
    baselineProtocol?: BaselineProtocolId;
    envMode?: ExecutionEnvironmentMode;
    safetyMode?: SafetyControlMode;
    gateConfig?: { validMaxCvPercent?: number; validMaxDriftPercent?: number };
    isColdStart?: boolean;
    skipWarmup?: boolean;
    includeWarmup?: boolean;
    includeTeardown?: boolean;
    teardownPowerTailS?: number;
    goal?: string;
    host?: string;
    bridgeHost?: string;
    forceSimulation?: boolean;
    allowCloudSimulatorFallback?: boolean;
    networkProfileId?: NetworkProfileId;
    customNetworkJoulesPerByte?: number;
    customNetworkCitation?: string;
    networkPowerModel?: Omit<NetworkPowerModelParams, 'durationSec'>;
    callbacks: StreamProgressCallback;
  }): Promise<BenchmarkResult> {
    const {
      prompt,
      model,
      hardware,
      quant,
      gridRegion,
      baselineProtocol = 'baseline_v2',
      envMode = 'quiet_lab',
      safetyMode = 'observe',
      gateConfig,
      isColdStart = false,
      skipWarmup = false,
      includeWarmup = false,
      includeTeardown = false,
      teardownPowerTailS = 2.0,
      goal = 'Single-prompt inference energy profiling',
      host = this.defaultHost,
      bridgeHost = this.defaultBridgeHost,
      forceSimulation = false,
      allowCloudSimulatorFallback = false,
      networkProfileId = DEFAULT_NETWORK_PROFILE_ID,
      customNetworkJoulesPerByte,
      customNetworkCitation,
      networkPowerModel,
      callbacks
    } = params;

    const resolvedGate = resolvePresetGateThresholds(envMode, gateConfig);

    const protocolRecord: ExperimentProtocolRecord = {
      schemaVersion: 'casualwatt.protocol/0.3',
      goal,
      baselineProtocol,
      environmentMode: envMode,
      safetyMode,
      skipWarmup: includeWarmup ? false : skipWarmup,
      isColdStart,
      includeWarmup,
      includeTeardown,
      teardownPowerTailS,
      maxQueue: 1,
      targetSampleRateHz: 20,
      effectiveSampleRateHz: 20,
      qualityGate: resolvedGate
    };

    if (model.isCloud) {
      return await this.runCloudInference({
        prompt,
        model,
        hardware,
        quant,
        gridRegion,
        protocolRecord,
        forceCloudSimulator: forceSimulation,
        allowSimulatorFallback: allowCloudSimulatorFallback,
        networkProfileId,
        customNetworkJoulesPerByte,
        customNetworkCitation,
        networkPowerModel,
        callbacks
      });
    }

    if (!forceSimulation) {
      try {
        const check = await this.checkConnection(host);
        if (check.ok) {
          const bridge = await this.checkSensorBridge(bridgeHost);
          return await this.runLiveOllama({
            prompt,
            model,
            hardware,
            quant,
            gridRegion,
            protocolRecord,
            host,
            bridgeHost,
            bridgeInfo: bridge,
            callbacks
          });
        }
      } catch {
        // Fallback cleanly to simulation while marking sourceMode = 'simulator'
      }
    }

    return await this.runSimulatedInference({
      prompt,
      model,
      hardware,
      quant,
      gridRegion,
      protocolRecord,
      callbacks
    });
  }

  /**
   * Executes a real Cloud LLM request via server-side `/api/cloud/generate` or an explicitly requested Cloud Simulator.
   * Strictly isolates remote datacenter compute (`cloud_server`) + WAN transport (`network_nic`) from local host power.
   */
  private static async runCloudInference(params: {
    prompt: string;
    model: OllamaModelInfo;
    hardware: HardwareProfile;
    quant: QuantizationLevel;
    gridRegion: CarbonGridRegion;
    protocolRecord: ExperimentProtocolRecord;
    forceCloudSimulator: boolean;
    allowSimulatorFallback: boolean;
    networkProfileId?: NetworkProfileId;
    customNetworkJoulesPerByte?: number;
    customNetworkCitation?: string;
    networkPowerModel?: Omit<NetworkPowerModelParams, 'durationSec'>;
    callbacks: StreamProgressCallback;
  }): Promise<BenchmarkResult> {
    const {
      prompt,
      model,
      hardware,
      quant,
      gridRegion,
      protocolRecord,
      forceCloudSimulator,
      allowSimulatorFallback,
      networkProfileId = DEFAULT_NETWORK_PROFILE_ID,
      customNetworkJoulesPerByte,
      customNetworkCitation,
      networkPowerModel,
      callbacks
    } = params;
    const provider: CloudProviderId = model.cloudProviderId || 'gemini';
    const cloudModelId = model.cloudModelId || model.tag;
    const isVideoModel = model.cloudCapability === 'video_impacts';

    callbacks.onPhaseChange('prefilling');
    callbacks.onPowerTick(hardware.idleWatts, 0, 0);

    let text = '';
    let promptTokens = 0;
    let completionTokens = 0;
    let latencyMs = 10;
    let requestBytes = new TextEncoder().encode(prompt).length;
    let responseBytes = 0;
    let isSimulated = false;
    let streamedLive = false;
    let cloudEnergyEstimate: Record<string, unknown> | null = null;
    let cloudTiming: CloudTimingBreakdown | null = null;
    let httpByteAttribution: HttpByteAttribution | null = null;

    if (isVideoModel) {
      isSimulated = true;
      callbacks.onPhaseChange('decoding');
      const videoSummary = `[Cloud Video Model — Analytical Mode]\nProvider: ${provider} (${cloudModelId})\nRequest routed to Python Tier 1-5 engine (fail-closed unless verified EcoLogits backend installed).`;
      callbacks.onToken(videoSummary, videoSummary);
      text = videoSummary;
      promptTokens = Math.max(8, Math.round(prompt.length / 4));
      completionTokens = 120;
      latencyMs = 250;
      responseBytes = new TextEncoder().encode(text).length;
      callbacks.onPowerTick(hardware.idleWatts, completionTokens, latencyMs);
    } else if (!forceCloudSimulator && !model.isEcoLogitsSimulation) {
      const requestBodyJson = JSON.stringify({
        provider,
        model: cloudModelId,
        prompt,
        maxTokens: 768,
        temperature: 0.2
      });

      const applyCloudPayload = (data: Record<string, unknown>) => {
        text = String(data.text || '');
        promptTokens = Number(data.promptTokens || 0);
        completionTokens = Number(data.completionTokens || 0);
        latencyMs = Math.max(1, Number(data.latencyMs || 1));
        requestBytes = Number(data.requestBytes || requestBytes);
        responseBytes = Number(data.responseBytes || new TextEncoder().encode(text).length);
        if (data.cloudEnergyEstimate && typeof data.cloudEnergyEstimate === 'object') {
          cloudEnergyEstimate = data.cloudEnergyEstimate as Record<string, unknown>;
        }
        if (data.timing && typeof data.timing === 'object') {
          cloudTiming = data.timing as CloudTimingBreakdown;
        }
        if (data.httpByteAttribution && typeof data.httpByteAttribution === 'object') {
          httpByteAttribution = data.httpByteAttribution as HttpByteAttribution;
        }
      };

      try {
        // 1) Prefer real SSE streaming for true TTFT & inter-token decode throughput measurement
        const streamRes = await fetch('/api/cloud/generate-stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: requestBodyJson
        });
        const streamContentType = (streamRes.headers.get('content-type') || '').toLowerCase();

        if (streamRes.ok && streamContentType.includes('text/event-stream') && streamRes.body) {
          streamedLive = true;
          const reader = streamRes.body.getReader();
          const decoder = new TextDecoder('utf-8');
          let sseBuffer = '';
          let currentEvent = 'message';
          let dataLines: string[] = [];
          let acc = '';
          let sawFirstDelta = false;
          let estTokens = 0;

          const dispatchSseEvent = (evtName: string, dataStr: string) => {
            if (!dataStr) return;
            let payload: Record<string, unknown>;
            try {
              payload = JSON.parse(dataStr) as Record<string, unknown>;
            } catch {
              return;
            }
            if (evtName === 'delta') {
              const delta = typeof payload.text === 'string' ? payload.text : '';
              if (delta) {
                if (!sawFirstDelta) {
                  sawFirstDelta = true;
                  callbacks.onPhaseChange('decoding');
                }
                acc += delta;
                estTokens += 1;
                callbacks.onToken(delta, acc);
                callbacks.onPowerTick(
                  hardware.idleWatts,
                  estTokens,
                  typeof payload.ttftE2eMs === 'number' ? payload.ttftE2eMs : 0
                );
              }
            } else if (evtName === 'done') {
              applyCloudPayload(payload);
            } else if (evtName === 'error') {
              const errMsg = typeof payload.message === 'string' ? payload.message : 'Cloud streaming upstream error';
              throw new Error(errMsg);
            }
          };

          const processBuffer = (flushAll: boolean) => {
            const lines = sseBuffer.split(/\r?\n/);
            sseBuffer = flushAll ? '' : (lines.pop() ?? '');
            for (const line of lines) {
              if (line === '') {
                if (dataLines.length > 0) {
                  dispatchSseEvent(currentEvent, dataLines.join('\n'));
                  dataLines = [];
                }
                currentEvent = 'message';
              } else if (line.startsWith('event:')) {
                currentEvent = line.slice(6).trim() || 'message';
              } else if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trimStart());
              }
            }
            if (flushAll && dataLines.length > 0) {
              dispatchSseEvent(currentEvent, dataLines.join('\n'));
              dataLines = [];
            }
          };

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              sseBuffer += decoder.decode(value, { stream: true });
              processBuffer(false);
            }
          }
          const tail = decoder.decode();
          if (tail) sseBuffer += tail;
          processBuffer(true);
        } else {
          // 2) Fallback to JSON /api/cloud/generate or inspect error status cleanly
          const parsedStreamErr = !streamRes.ok
            ? await this.parseJsonResponse<Record<string, unknown>>(streamRes)
            : null;
          if (parsedStreamErr && !parsedStreamErr.okJson && !parsedStreamErr.isHtml) {
            // Try standard JSON route in case proxy only mounts /api/cloud/generate
          } else if (parsedStreamErr?.isHtml) {
            if (allowSimulatorFallback) {
              isSimulated = true;
            } else {
              throw new Error(
                'Cloud proxy /api/cloud/generate non disponibile in preview statica. Avvia il server Express (npm run dev) o attiva il fallback simulatore.'
              );
            }
          } else if (!streamRes.ok && parsedStreamErr?.okJson) {
            const errPayload = parsedStreamErr.data || {};
            const errCode = String(errPayload.error_code || '');
            const isFallbackEligible =
              errCode === 'provider_key_missing' ||
              errCode === 'provider_key_invalid' ||
              errCode === 'cloud_upstream_error' ||
              streamRes.status === 502 ||
              streamRes.status === 503;
            if (isFallbackEligible && allowSimulatorFallback) {
              isSimulated = true;
            } else if (streamRes.status !== 404) {
              throw new Error(
                typeof errPayload.message === 'string' && errPayload.message
                  ? errPayload.message
                  : `Cloud proxy error (${streamRes.status})`
              );
            }
          }

          if (!isSimulated) {
            const apiRes = await fetch('/api/cloud/generate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: requestBodyJson
            });
            const parsed = await this.parseJsonResponse<Record<string, unknown>>(apiRes);

            if (!parsed.okJson || parsed.isHtml) {
              if (allowSimulatorFallback) {
                isSimulated = true;
              } else {
                throw new Error(
                  'Cloud proxy /api/cloud/generate non disponibile in preview statica. Avvia il server Express (npm run dev) o attiva il fallback simulatore.'
                );
              }
            } else if (!apiRes.ok) {
              const errPayload = parsed.data || {};
              const errCode = String(errPayload.error_code || '');
              const isFallbackEligible =
                errCode === 'provider_key_missing' ||
                errCode === 'provider_key_invalid' ||
                errCode === 'cloud_upstream_error' ||
                apiRes.status === 502 ||
                apiRes.status === 503;
              if (isFallbackEligible && allowSimulatorFallback) {
                isSimulated = true;
              } else {
                throw new Error(
                  typeof errPayload.message === 'string' && errPayload.message
                    ? errPayload.message
                    : `Cloud proxy error (${apiRes.status})`
                );
              }
            } else {
              applyCloudPayload(parsed.data || {});
            }
          }
        }
      } catch (err) {
        if (allowSimulatorFallback) {
          isSimulated = true;
        } else {
          throw err;
        }
      }
    } else {
      isSimulated = true;
    }

    if (isSimulated && !isVideoModel) {
      callbacks.onPhaseChange('decoding');
      const simTokens = generateSimulatedResponse(prompt, model);
      const start = performance.now();
      let firstSimTokenMs: number | null = null;
      let acc = '';
      for (let i = 0; i < simTokens.length; i++) {
        acc += simTokens[i];
        if (firstSimTokenMs === null) {
          firstSimTokenMs = Math.max(1, Math.round(performance.now() - start));
        }
        if (i % 4 === 0 || i === simTokens.length - 1) {
          callbacks.onToken(simTokens[i], acc);
          callbacks.onPowerTick(hardware.idleWatts, i + 1, performance.now() - start);
          await new Promise((r) => setTimeout(r, 12));
        }
      }
      text = acc;
      promptTokens = Math.max(10, Math.round(prompt.length / 4));
      completionTokens = simTokens.length;
      latencyMs = Math.max(50, Math.round(performance.now() - start));
      responseBytes = new TextEncoder().encode(text).length;
      const simDecodeMs = Math.max(1, latencyMs - (firstSimTokenMs ?? 0));
      cloudTiming = {
        ttftE2eMs: firstSimTokenMs,
        networkHeadersWaitMs: null,
        decodeDurationMs: simDecodeMs,
        totalLatencyMs: latencyMs,
        decodeTpsStream:
          completionTokens > 1 && simDecodeMs > 0
            ? Number(((completionTokens - 1) / (simDecodeMs / 1000)).toFixed(2))
            : null,
        tpsBasis: 'simulated_stream',
        providerProcessingTimeMs: null,
        isStreaming: true
      };
      httpByteAttribution = {
        uncompressedHttpPayloadBytes: requestBytes + responseBytes,
        requestPayloadBytes: requestBytes,
        responsePayloadBytes: responseBytes,
        compressedWireBytes: null,
        headerBytes: null,
        sseFramingBytes: 0,
        networkTransferDurationS: Number((latencyMs / 1000).toFixed(6)),
        contentEncoding: null,
        byteAttributionScope: 'sdk_payload_approximation'
      };
    } else if (!isVideoModel && !streamedLive) {
      callbacks.onPhaseChange('decoding');
      callbacks.onToken(text, text);
      callbacks.onPowerTick(hardware.idleWatts, completionTokens, latencyMs);
    }

    callbacks.onPhaseChange('completed');

    const totalTokens = promptTokens + completionTokens;
    const evalDurationSec = Math.max(0.05, latencyMs / 1000);
    const attributedReqBytes = httpByteAttribution?.requestPayloadBytes ?? requestBytes;
    const attributedRespBytes = httpByteAttribution?.responsePayloadBytes ?? responseBytes;
    const networkEnergy = estimateNetworkTransferEnergy(attributedReqBytes, attributedRespBytes, {
      profileId: networkProfileId,
      joulesPerByte: customNetworkJoulesPerByte,
      sourceCitation: customNetworkCitation,
      powerModel:
        networkProfileId === 'mytton_2024_power_model' && networkPowerModel
          ? {
              ...networkPowerModel,
              durationSec: httpByteAttribution?.networkTransferDurationS ?? evalDurationSec
            }
          : undefined
    });

    const baselineEvidence = evaluateBaselineSession({
      protocol: protocolRecord.baselineProtocol,
      hardware,
      envMode: protocolRecord.environmentMode,
      preBlockMeans: [hardware.idleWatts, hardware.idleWatts, hardware.idleWatts],
      postBlockMeans: [hardware.idleWatts, hardware.idleWatts, hardware.idleWatts]
    });

    // Fetch unified Python Tier 1-5 cloud estimate if not already returned by /api/cloud/generate
    if (!cloudEnergyEstimate) {
      try {
        const estRes = await fetch('/api/cloud/estimate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            provider,
            model: cloudModelId,
            promptTokens,
            completionTokens,
            durationS: evalDurationSec
          })
        });
        const estParsed = await this.parseJsonResponse<Record<string, unknown>>(estRes);
        if (estParsed.okJson && estParsed.data) {
          cloudEnergyEstimate = estParsed.data;
        }
      } catch {
        cloudEnergyEstimate = null;
      }
    }

    const estStatus = typeof cloudEnergyEstimate?.status === 'string' ? cloudEnergyEstimate.status : 'UNAVAILABLE';
    let estTotalJ =
      estStatus === 'QUALIFIED' &&
      typeof cloudEnergyEstimate?.total_energy_j === 'number' &&
      Number.isFinite(cloudEnergyEstimate.total_energy_j)
        ? Number((cloudEnergyEstimate.total_energy_j as number).toFixed(6))
        : null;
    let estTier = typeof cloudEnergyEstimate?.tier === 'string' ? cloudEnergyEstimate.tier : 'tier_5_unavailable';
    let estMethod =
      typeof cloudEnergyEstimate?.method === 'string'
        ? cloudEnergyEstimate.method
        : isVideoModel
          ? 'unavailable_removed_heuristic_video_c5'
          : 'unavailable_tier5_fail_closed';
    let estUncJ =
      typeof cloudEnergyEstimate?.uncertainty_j === 'number' && Number.isFinite(cloudEnergyEstimate.uncertainty_j)
        ? Number((cloudEnergyEstimate.uncertainty_j as number).toFixed(6))
        : null;
    let estUncSem = (
      typeof cloudEnergyEstimate?.uncertainty_semantics === 'string'
        ? cloudEnergyEstimate.uncertainty_semantics
        : 'unavailable'
    ) as UncertaintySemantics;
    let estItJ =
      typeof cloudEnergyEstimate?.it_energy_j === 'number' && Number.isFinite(cloudEnergyEstimate.it_energy_j)
        ? Number((cloudEnergyEstimate.it_energy_j as number).toFixed(6))
        : null;
    let estPue =
      typeof cloudEnergyEstimate?.pue === 'number' && Number.isFinite(cloudEnergyEstimate.pue)
        ? Number((cloudEnergyEstimate.pue as number).toFixed(4))
        : null;
    let estPueOvJ =
      typeof cloudEnergyEstimate?.pue_overhead_j === 'number' && Number.isFinite(cloudEnergyEstimate.pue_overhead_j)
        ? Number((cloudEnergyEstimate.pue_overhead_j as number).toFixed(6))
        : null;
    const estPrefillJ =
      typeof cloudEnergyEstimate?.prefill_energy_j === 'number' && Number.isFinite(cloudEnergyEstimate.prefill_energy_j)
        ? Number((cloudEnergyEstimate.prefill_energy_j as number).toFixed(6))
        : null;
    const estDecodeJ =
      typeof cloudEnergyEstimate?.decode_energy_j === 'number' && Number.isFinite(cloudEnergyEstimate.decode_energy_j)
        ? Number((cloudEnergyEstimate.decode_energy_j as number).toFixed(6))
        : null;
    let estRangeMinJ =
      typeof cloudEnergyEstimate?.range_min_j === 'number' && Number.isFinite(cloudEnergyEstimate.range_min_j)
        ? Number((cloudEnergyEstimate.range_min_j as number).toFixed(6))
        : null;
    let estRangeMaxJ =
      typeof cloudEnergyEstimate?.range_max_j === 'number' && Number.isFinite(cloudEnergyEstimate.range_max_j)
        ? Number((cloudEnergyEstimate.range_max_j as number).toFixed(6))
        : null;
    let estProvenanceSummary =
      typeof cloudEnergyEstimate?.provenance_summary === 'string' ? cloudEnergyEstimate.provenance_summary : null;

    // When the user explicitly selects a model under "Simulazione EcoLogits" and Python Tier 1-3 is unavailable
    // (e.g. closed-weight model without local pip `ecologits`), apply EcoLogits' published parametric equation
    // from models.json strictly as an analytical simulation (`cloud_simulator`), never for live API runs.
    if (estTotalJ === null && model.isEcoLogitsSimulation && !isVideoModel && completionTokens > 0) {
      const activeB = Math.max(1, model.activeParametersB ?? (model.parameterSizeB || 16));
      const pueVal = 1.2;
      const gpuJPerTok = 0.32076 * activeB + 5.148;
      const itJ = Number((gpuJPerTok * completionTokens).toFixed(6));
      const totJ = Number((itJ * pueVal).toFixed(6));
      estItJ = itJ;
      estPue = pueVal;
      estPueOvJ = Number((totJ - itJ).toFixed(6));
      estTotalJ = totJ;
      estRangeMinJ = Number((totJ * 0.78).toFixed(6));
      estRangeMaxJ = Number((totJ * 1.22).toFixed(6));
      estUncJ = Number((0.5 * (estRangeMaxJ - estRangeMinJ)).toFixed(6));
      estUncSem = 'modelled_range_interval_semi_width';
      estTier = 'tier_3_ecologits_sim';
      estMethod = 'ecologits-models-json-parametric-sim';
      estProvenanceSummary = `EcoLogits models.json analytical simulation (active_params=${activeB}B, PUE=${pueVal}, non-live)`;
    }

    const cloudUnavailableReason =
      estTotalJ !== null
        ? undefined
        : typeof cloudEnergyEstimate?.unavailable_reason === 'string'
          ? cloudEnergyEstimate.unavailable_reason
          : 'Cloud estimation unavailable (Express /api/cloud/estimate offline or Tier 5 fail-closed).';

    const grossEnergyJ: number | null = estTotalJ;
    const rawStatus: RawQualityStatus = grossEnergyJ !== null ? 'QUALIFIED' : 'UNAVAILABLE';
    const qualityBadge = mapRawStatusToUiBadge(rawStatus);
    const totalWattHours: number | null = grossEnergyJ !== null ? Number((grossEnergyJ / 3600).toFixed(6)) : null;
    const whPerToken: number | null =
      totalWattHours !== null && totalTokens > 0 ? Number((totalWattHours / totalTokens).toFixed(8)) : null;
    const joulesPerTotalToken = computeJoulesPerTotalToken(grossEnergyJ, totalTokens);
    const joulesPerOutputToken = computeJoulesPerOutputToken(grossEnergyJ, completionTokens);
    const joulesPerToken: number | null =
      joulesPerTotalToken !== null ? Number(joulesPerTotalToken.toFixed(4)) : null;
    const edpJS = computeEdpJS(grossEnergyJ, evalDurationSec);
    const ed2pJS2 = computeEd2pJS2(grossEnergyJ, evalDurationSec);
    // Keep electricity wholesale cost distinct from Cloud API USD pricing (null until explicit provider pricing tariff supplied)
    const cost: number | null = null;
    const co2Grams: number | null =
      totalWattHours !== null ? Number(((totalWattHours / 1000) * gridRegion.gCO2PerKWh).toFixed(4)) : null;
    const now = Date.now();
    const netSummary = networkEnergy
      ? networkEnergy.networkProfile?.modelFamily === 'power_model'
        ? `Network WAN power model (${networkEnergy.joules} J = ${networkEnergy.networkProfile.baseloadEnergyJ} J baseload + ${networkEnergy.networkProfile.dynamicEnergyJ} J dynamic; profile=${networkEnergy.networkProfile.profileId}) — Modello, non validato su hardware (qualifiedForGum=false).`
        : `Network WAN transfer energy (${networkEnergy.joules} J, profile=${networkEnergy.networkProfile?.profileId}, status=${networkEnergy.networkProfile?.temporalStatus}) isolated in domain network_nic — Modello, non validato su hardware.`
      : 'Network WAN energy: N/A (non stimata / esclusa dal perimetro — mai 0 J).';

    const cloudHeadline =
      grossEnergyJ !== null
        ? `Cloud datacenter energy [MODELLED ${estTier}]: ${grossEnergyJ.toFixed(3)} J${estUncJ !== null ? ` (±${estUncJ.toFixed(3)} J)` : ''} via ${estMethod}.`
        : `Cloud datacenter energy UNAVAILABLE (${estTier}: ${cloudUnavailableReason}).`;

    return {
      id: `cloud-${now}-${Math.random().toString(36).slice(2, 7)}`,
      runId: `run_${now.toString(36)}`,
      timestamp: now,
      wallTimeUtc: new Date(now).toISOString(),
      executionTarget: 'cloud_model',
      cloudProvider: provider,
      modelName: model.name,
      modelTag: cloudModelId,
      quantization: quant.name,
      hardware,
      gridRegion,
      promptText: prompt,
      responseSnippet: text,
      isSimulated,
      sourceMode: isSimulated ? 'cloud_simulator' : 'cloud_api_live',
      rawStatus,
      qualityStatus: rawStatus,
      qualityBadge,
      qualityMetrics: {
        snr: null,
        driftPercent: null,
        cvPercent: null,
        reasons: [
          cloudHeadline,
          netSummary
        ]
      },
      qualityNotes: [
        isVideoModel
          ? `Cloud video (${provider}/${cloudModelId}): ${cloudHeadline}`
          : isSimulated
            ? `Cloud Simulator mode (${provider}/${cloudModelId}): ${cloudHeadline}`
            : `Live Cloud API (${provider}/${cloudModelId}) executed server-side in ${latencyMs} ms.`,
        `${cloudHeadline}; ${netSummary}`
      ],
      protocolRecord,
      baselineEvidence,
      rawSamples: [],
      powerHistory: [],
      cloudTiming,
      httpByteAttribution,
      promptTokens,
      completionTokens,
      totalTokens,
      promptDurationMs: cloudTiming?.ttftE2eMs ?? 0,
      evalDurationMs: cloudTiming?.decodeDurationMs ?? latencyMs,
      totalDurationMs: latencyMs,
      tokensPerSecond:
        cloudTiming?.decodeTpsStream && cloudTiming.decodeTpsStream > 0
          ? cloudTiming.decodeTpsStream
          : Number((completionTokens / evalDurationSec).toFixed(1)),
      avgPowerWatts: null,
      peakPowerWatts: null,
      grossEnergy: {
        kind: 'modelled',
        domain: 'cloud_server',
        method: estMethod,
        joules: grossEnergyJ,
        uncertaintyJ: estUncJ,
        status: rawStatus,
        uncertaintySemantics: estUncSem,
        coverageFactorK: null,
        qualifiedForGum: false,
        tier: estTier,
        itEnergyJ: estItJ,
        pue: estPue,
        pueOverheadJ: estPueOvJ,
        prefillEnergyJ: estPrefillJ,
        decodeEnergyJ: estDecodeJ,
        rangeMinJ: estRangeMinJ,
        rangeMaxJ: estRangeMaxJ,
        unavailableReason: cloudUnavailableReason,
        provenanceSummary: estProvenanceSummary
      },
      incrementalEnergy: {
        kind: 'derived',
        domain: 'cloud_server',
        method: 'not_applicable_remote_cloud',
        joules: null,
        uncertaintyJ: null,
        status: 'UNAVAILABLE',
        uncertaintySemantics: 'unavailable',
        coverageFactorK: null,
        qualifiedForGum: false,
        standardUncertaintyJ: null,
        conservativeBoundJ: null
      },
      allocatedEnergy: {
        kind: 'allocated',
        domain: 'cloud_server',
        method: 'not_applicable_remote_cloud',
        joules: null,
        uncertaintyJ: null,
        status: 'UNAVAILABLE',
        uncertaintySemantics: 'unavailable',
        coverageFactorK: null,
        qualifiedForGum: false
      },
      cloudModelledEnergy: {
        kind: 'modelled',
        domain: 'cloud_server',
        method: estMethod,
        joules: grossEnergyJ,
        uncertaintyJ: estUncJ,
        status: rawStatus,
        uncertaintySemantics: estUncSem,
        coverageFactorK: null,
        qualifiedForGum: false,
        tier: estTier,
        itEnergyJ: estItJ,
        pue: estPue,
        pueOverheadJ: estPueOvJ,
        prefillEnergyJ: estPrefillJ,
        decodeEnergyJ: estDecodeJ,
        rangeMinJ: estRangeMinJ,
        rangeMaxJ: estRangeMaxJ,
        unavailableReason: cloudUnavailableReason,
        provenanceSummary: estProvenanceSummary
      },
      networkEnergy,
      judgeEnergy: null,
      phaseBreakdown: buildModelledPhaseBreakdown({
        phases: [
          {
            phase: 'cold_load',
            durationS: 0,
            powerW: null,
            provenance: 'not_applicable',
            notApplicableReason: 'not_applicable_remote_cloud_service'
          },
          {
            phase: 'warm_up',
            durationS: 0,
            powerW: null,
            provenance: 'not_applicable',
            notApplicableReason: 'not_applicable_remote_cloud_service'
          },
          {
            phase: 'prefill',
            durationS: Math.max(0.001, (cloudTiming?.ttftE2eMs ?? latencyMs * 0.25) / 1000),
            powerW: null,
            grossEnergyJ: estPrefillJ ?? null,
            tokens: promptTokens,
            provenance: estPrefillJ !== null ? 'modelled_timing_split' : 'not_applicable',
            notApplicableReason: estPrefillJ === null ? 'cloud_estimator_does_not_provide_phase_energy_split' : undefined
          },
          {
            phase: 'decode',
            durationS: Math.max(0.001, (cloudTiming?.decodeDurationMs ?? latencyMs * 0.75) / 1000),
            powerW: null,
            grossEnergyJ: estDecodeJ ?? null,
            tokens: completionTokens,
            provenance: estDecodeJ !== null ? 'modelled_timing_split' : 'not_applicable',
            notApplicableReason: estDecodeJ === null ? 'cloud_estimator_does_not_provide_phase_energy_split' : undefined
          },
          {
            phase: 'teardown',
            durationS: 0,
            powerW: null,
            provenance: 'not_applicable',
            notApplicableReason: 'not_applicable_remote_cloud_service'
          }
        ],
        baselineWatts: null,
        minReliableDurationS: 0.2,
        note: 'cloud_api_modelled_prefill_decode_remote_lifecycle_not_applicable'
      }),
      totalJoules: grossEnergyJ,
      incrementalJoules: null,
      edpJS,
      ed2pJS2,
      totalWattHours,
      whPerToken,
      joulesPerToken,
      joulesPerTotalToken,
      joulesPerOutputToken,
      cost,
      co2Grams,
      equivalencies: null
    };
  }

  private static async runLiveOllama(params: {
    prompt: string;
    model: OllamaModelInfo;
    hardware: HardwareProfile;
    quant: QuantizationLevel;
    gridRegion: CarbonGridRegion;
    protocolRecord: ExperimentProtocolRecord;
    host: string;
    bridgeHost: string;
    bridgeInfo: {
      ok: boolean;
      provider?: string;
      domain?: EnergyDomain;
      quiescence?: QuiescenceReport | null;
    };
    callbacks: StreamProgressCallback;
  }): Promise<BenchmarkResult> {
    const { prompt, model, hardware, quant, gridRegion, protocolRecord, host, bridgeHost, bridgeInfo, callbacks } = params;
    const cleanHost = host.replace(/\/$/, '');

    const rawSamples: RawSample[] = [];
    const powerHistory: { timestamp: number; watts: number; tokens: number; phase?: string }[] = [];
    let seq = 0;

    // If cold-load isolation is enabled, evict model BEFORE baseline_pre so cold_load genuinely loads weights
    if (protocolRecord.isColdStart) {
      await this.unloadOllamaModel(cleanHost, model.tag);
    }

    callbacks.onPhaseChange('baseline_pre');
    let preMeans: number[] = [];
    let bridgeSessionId: string | null = null;
    let sessionQuiescence: QuiescenceReport | null | undefined = bridgeInfo.quiescence;
    let markerFailures = 0;

    if (bridgeInfo.ok) {
      try {
        const startRes = await fetch(`${bridgeHost.replace(/\/$/, '')}/session/begin`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            baseline_protocol: protocolRecord.baselineProtocol,
            environment_mode: protocolRecord.environmentMode,
            gate_valid_max_cv_percent: protocolRecord.qualityGate?.validMaxCvPercent,
            gate_valid_max_drift_percent: protocolRecord.qualityGate?.validMaxDriftPercent,
            execution_mode: 'live_interactive' as ExecutionMode,
            ui_active: true,
            web_server_active: true,
            record_curve: true
          })
        });
        if (startRes.ok) {
          const d = await startRes.json();
          bridgeSessionId = d.session_id || null;
          if (d.quiescence) sessionQuiescence = this.normalizeQuiescenceReport(d.quiescence);
          if (Array.isArray(d.pre_block_means) && d.pre_block_means.length > 0) {
            preMeans = d.pre_block_means.filter((v: unknown): v is number => typeof v === 'number');
          }
        }
      } catch {
        bridgeSessionId = null;
      }
    }

    if (preMeans.length === 0) {
      for (let b = 0; b < 3; b++) {
        const w = Number((hardware.idleWatts + (Math.random() - 0.5) * 0.8).toFixed(2));
        preMeans.push(w);
      }
    }
    for (const w of preMeans) {
      rawSamples.push({
        seq: seq++,
        monotonicMs: Math.round(performance.now()),
        wallTimeUtc: new Date().toISOString(),
        watts: bridgeSessionId ? w : null,
        phase: 'baseline_pre',
        domain: bridgeSessionId ? (bridgeInfo.domain || 'host_emi') : 'simulated_physics',
        tokensSoFar: 0
      });
    }
    if (!bridgeSessionId) {
      await new Promise(r => setTimeout(r, 250));
    }

    const sessionStartMs = performance.now();
    const coldLoadWatts = calculatePowerDrawWatts(hardware, 'cold_load', model, quant, protocolRecord.environmentMode);
    const warmUpWatts = calculatePowerDrawWatts(hardware, 'warm_up', model, quant, protocolRecord.environmentMode);
    const prefillWatts = calculatePowerDrawWatts(hardware, 'prefill', model, quant, protocolRecord.environmentMode);
    const decodeWatts = calculatePowerDrawWatts(hardware, 'decode', model, quant, protocolRecord.environmentMode);
    const teardownWatts = calculatePowerDrawWatts(hardware, 'teardown', model, quant, protocolRecord.environmentMode);

    let coldLoadMeasuredMs = 0;
    let warmUpMeasuredMs = 0;
    let teardownMeasuredMs = 0;

    // Phase 1 (optional): Isolated Cold-Load (weights disk/RAM -> VRAM)
    if (protocolRecord.isColdStart) {
      callbacks.onPhaseChange('cold_load');
      const coldStart = performance.now();
      if (!(await this.markBridgePhase(bridgeHost, bridgeSessionId, 'cold_load', 'start')) && bridgeSessionId) {
        markerFailures++;
      }
      callbacks.onPowerTick(coldLoadWatts, 0, Math.round(coldStart - sessionStartMs));
      powerHistory.push({
        timestamp: Math.round(coldStart - sessionStartMs),
        watts: coldLoadWatts,
        tokens: 0,
        phase: 'cold_load'
      });
      rawSamples.push({
        seq: seq++,
        monotonicMs: Math.round(coldStart),
        wallTimeUtc: new Date().toISOString(),
        watts: coldLoadWatts,
        phase: 'cold_load',
        domain: bridgeSessionId ? (bridgeInfo.domain || 'host_emi') : 'simulated_physics',
        tokensSoFar: 0
      });
      try {
        await fetch(`${cleanHost}/api/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: model.tag, prompt: '', stream: false, keep_alive: '5m' })
        });
      } catch {
        // Best-effort preload; main generate will still load if needed
      }
      coldLoadMeasuredMs = Math.max(20, performance.now() - coldStart);
      if (!(await this.markBridgePhase(bridgeHost, bridgeSessionId, 'cold_load', 'end')) && bridgeSessionId) {
        markerFailures++;
      }
    }

    // Phase 2 (optional): Diagnostic Warm-up (kernel compilation / KV allocation)
    const shouldRunWarmup = Boolean(protocolRecord.includeWarmup);
    if (shouldRunWarmup) {
      callbacks.onPhaseChange('warmup');
      const warmStart = performance.now();
      if (!(await this.markBridgePhase(bridgeHost, bridgeSessionId, 'warm_up', 'start')) && bridgeSessionId) {
        markerFailures++;
      }
      callbacks.onPowerTick(warmUpWatts, 0, Math.round(warmStart - sessionStartMs));
      powerHistory.push({
        timestamp: Math.round(warmStart - sessionStartMs),
        watts: warmUpWatts,
        tokens: 0,
        phase: 'warm_up'
      });
      rawSamples.push({
        seq: seq++,
        monotonicMs: Math.round(warmStart),
        wallTimeUtc: new Date().toISOString(),
        watts: warmUpWatts,
        phase: 'warmup',
        domain: bridgeSessionId ? (bridgeInfo.domain || 'host_emi') : 'simulated_physics',
        tokensSoFar: 0
      });
      try {
        await fetch(`${cleanHost}/api/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: model.tag,
            prompt: 'Warmup check. Reply OK.',
            stream: false,
            options: { num_predict: 4, temperature: 0 }
          })
        });
      } catch {
        // Ignore non-fatal warmup error
      }
      warmUpMeasuredMs = Math.max(20, performance.now() - warmStart);
      if (!(await this.markBridgePhase(bridgeHost, bridgeSessionId, 'warm_up', 'end')) && bridgeSessionId) {
        markerFailures++;
      }
    }

    // Phase 3: Prefill (compute-bound prompt evaluation)
    callbacks.onPhaseChange('prefilling');
    const startTime = performance.now();
    if (!(await this.markBridgePhase(bridgeHost, bridgeSessionId, 'prefill', 'start')) && bridgeSessionId) {
      markerFailures++;
    }

    callbacks.onPowerTick(prefillWatts, 0, Math.round(startTime - sessionStartMs));
    powerHistory.push({
      timestamp: Math.round(startTime - sessionStartMs),
      watts: prefillWatts,
      tokens: 0,
      phase: 'prefill'
    });
    rawSamples.push({
      seq: seq++,
      monotonicMs: Math.round(startTime),
      wallTimeUtc: new Date().toISOString(),
      watts: prefillWatts,
      phase: 'prefill',
      domain: bridgeSessionId ? (bridgeInfo.domain || 'host_emi') : 'simulated_physics',
      tokensSoFar: 0
    });

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 90000);
    let response: Response;
    try {
      response = await fetch(`${cleanHost}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: model.tag,
          prompt,
          stream: true
        }),
        signal: controller.signal
      });
    } catch (err: any) {
      clearTimeout(timeoutId);
      if (err?.name === 'AbortError') {
        throw new Error('Ollama generation timed out after 90s. Model may be hanging or unresponsive.');
      }
      throw err;
    }
    clearTimeout(timeoutId);

    if (!response.ok || !response.body) {
      throw new Error(`Ollama error HTTP ${response.status}: ${response.statusText}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let accumulatedText = '';
    let tokenCount = 0;
    let finalStats: any = null;
    let firstTokenReceived = false;
    let firstTokenPerfMs: number | null = null;

    const powerInterval = setInterval(() => {
      const elapsedMs = performance.now() - sessionStartMs;
      const activePhase = firstTokenReceived ? 'decoding' : 'prefill';
      const baseWatts = firstTokenReceived ? decodeWatts : prefillWatts;
      const jitter = (Math.random() - 0.5) * 3.0;
      const currentWatts = Math.max(hardware.idleWatts, Number((baseWatts + jitter).toFixed(1)));
      callbacks.onPowerTick(currentWatts, tokenCount, elapsedMs);
      powerHistory.push({ timestamp: Math.round(elapsedMs), watts: currentWatts, tokens: tokenCount, phase: activePhase });
      rawSamples.push({
        seq: seq++,
        monotonicMs: Math.round(performance.now()),
        wallTimeUtc: new Date().toISOString(),
        watts: currentWatts,
        phase: activePhase,
        domain: bridgeSessionId ? (bridgeInfo.domain || 'host_emi') : 'simulated_physics',
        tokensSoFar: tokenCount
      });
    }, 150);

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        const lines = chunk.split('\n').filter(Boolean);
        for (const line of lines) {
          try {
            const data = JSON.parse(line);
            const hasTokenContent = Boolean(data.response || data.thinking);
            if (!firstTokenReceived && hasTokenContent) {
              // Exact TTFT boundary: closes prefill and starts decode at the same cumulative counter snapshot
              firstTokenReceived = true;
              firstTokenPerfMs = performance.now();
              callbacks.onPhaseChange('decoding');
              void this.markBridgePhase(bridgeHost, bridgeSessionId, 'decode', 'start').then((ok) => {
                if (!ok && bridgeSessionId) markerFailures++;
              });
            }
            if (data.response) {
              accumulatedText += data.response;
              tokenCount++;
              callbacks.onToken(data.response, accumulatedText);
            }
            if (data.done) finalStats = data;
          } catch {
            // Ignore partial chunks
          }
        }
      }
    } finally {
      clearInterval(powerInterval);
    }

    const inferenceEndMs = performance.now();
    if (firstTokenReceived) {
      if (!(await this.markBridgePhase(bridgeHost, bridgeSessionId, 'decode', 'end')) && bridgeSessionId) {
        markerFailures++;
      }
    } else {
      if (!(await this.markBridgePhase(bridgeHost, bridgeSessionId, 'prefill', 'end')) && bridgeSessionId) {
        markerFailures++;
      }
    }

    // Phase 5 (optional): Teardown (explicit unload keep_alive=0 + power-tail observation before baseline_post)
    const shouldRunTeardown = Boolean(protocolRecord.includeTeardown);
    const powerTailS = Math.max(0, Math.min(10, Number(protocolRecord.teardownPowerTailS ?? 2.0)));
    if (shouldRunTeardown) {
      callbacks.onPhaseChange('teardown');
      const tdStart = performance.now();
      if (!(await this.markBridgePhase(bridgeHost, bridgeSessionId, 'teardown', 'start')) && bridgeSessionId) {
        markerFailures++;
      }
      callbacks.onPowerTick(teardownWatts, tokenCount, Math.round(tdStart - sessionStartMs));
      powerHistory.push({
        timestamp: Math.round(tdStart - sessionStartMs),
        watts: teardownWatts,
        tokens: tokenCount,
        phase: 'teardown'
      });
      rawSamples.push({
        seq: seq++,
        monotonicMs: Math.round(tdStart),
        wallTimeUtc: new Date().toISOString(),
        watts: teardownWatts,
        phase: 'teardown',
        domain: bridgeSessionId ? (bridgeInfo.domain || 'host_emi') : 'simulated_physics',
        tokensSoFar: tokenCount
      });
      await this.unloadOllamaModel(cleanHost, model.tag);
      if (powerTailS > 0) {
        const steps = Math.max(1, Math.round(powerTailS / 0.25));
        for (let step = 1; step <= steps; step++) {
          await new Promise(r => setTimeout(r, (powerTailS * 1000) / steps));
          const decay = 1 - step / (steps + 1);
          const tailW = Number((hardware.idleWatts + (teardownWatts - hardware.idleWatts) * decay).toFixed(1));
          const elapsedMs = performance.now() - sessionStartMs;
          callbacks.onPowerTick(tailW, tokenCount, elapsedMs);
          powerHistory.push({ timestamp: Math.round(elapsedMs), watts: tailW, tokens: tokenCount, phase: 'teardown' });
        }
      }
      teardownMeasuredMs = Math.max(20, performance.now() - tdStart);
      if (!(await this.markBridgePhase(bridgeHost, bridgeSessionId, 'teardown', 'end')) && bridgeSessionId) {
        markerFailures++;
      }
    }

    const totalElapsedMs = inferenceEndMs - startTime;
    const promptDurationMs = finalStats?.prompt_eval_duration
      ? Math.round(finalStats.prompt_eval_duration / 1_000_000)
      : firstTokenPerfMs !== null
        ? Math.max(20, Math.round(firstTokenPerfMs - startTime))
        : Math.max(40, Math.round(totalElapsedMs * 0.15));

    const evalDurationMs = finalStats?.eval_duration
      ? Math.round(finalStats.eval_duration / 1_000_000)
      : firstTokenPerfMs !== null
        ? Math.max(20, Math.round(inferenceEndMs - firstTokenPerfMs))
        : Math.max(40, totalElapsedMs - promptDurationMs);

    const promptTokens = finalStats?.prompt_eval_count || Math.max(10, Math.round(prompt.length / 4));
    const completionTokens = finalStats?.eval_count || tokenCount;

    let postMeans: number[] | undefined;
    let measuredGrossJ: number | undefined;
    let measuredGrossUncertaintyJ: number | null | undefined;
    let measuredGrossQualifiedForGum = false;
    let measuredGrossCoverageK: number | null = null;
    let measuredGrossUncertaintyMethod: string | undefined;
    let bridgeRawStatus: RawQualityStatus | undefined;
    let bridgeSnr: number | null = null;
    let bridgeDriftPct: number | null = null;
    let bridgeCvPct: number | null = null;
    let bridgeReasons: string[] = [];
    let bridgePhaseBreakdown: PhaseBreakdownSummary | null = null;

    if (protocolRecord.baselineProtocol === 'baseline_v2') {
      callbacks.onPhaseChange('baseline_post');
    }

    let bridgeGateThresholds: QualityGateThresholds | undefined = protocolRecord.qualityGate;
    let bridgeSamplingStats:
      | { sampleCount: number; requestedIntervalS: number | null; actualIntervalMedianS: number | null }
      | undefined;

    if (bridgeSessionId) {
      try {
        const finRes = await fetch(`${bridgeHost.replace(/\/$/, '')}/session/${bridgeSessionId}/finish`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            token_counts: {
              prompt_tokens: promptTokens,
              completion_tokens: completionTokens
            },
            ollama_durations_s: {
              load_duration_s: finalStats?.load_duration ? finalStats.load_duration / 1e9 : undefined,
              prompt_eval_duration_s: finalStats?.prompt_eval_duration
                ? finalStats.prompt_eval_duration / 1e9
                : undefined,
              eval_duration_s: finalStats?.eval_duration ? finalStats.eval_duration / 1e9 : undefined
            }
          })
        });
        if (finRes.ok) {
          const finData = await finRes.json();
          if (typeof finData.gross_energy_j === 'number') {
            measuredGrossJ = finData.gross_energy_j;
          }
          if (typeof finData.gross_uncertainty_j === 'number') {
            measuredGrossUncertaintyJ = finData.gross_uncertainty_j;
          }
          if (typeof finData.gross_uncertainty_qualified_for_gum === 'boolean') {
            measuredGrossQualifiedForGum = finData.gross_uncertainty_qualified_for_gum;
          }
          if (typeof finData.gross_uncertainty_coverage_k === 'number') {
            measuredGrossCoverageK = finData.gross_uncertainty_coverage_k;
          }
          if (typeof finData.gross_uncertainty_method === 'string') {
            measuredGrossUncertaintyMethod = finData.gross_uncertainty_method;
          }
          if (Array.isArray(finData.post_block_means) && finData.post_block_means.length > 0) {
            postMeans = finData.post_block_means.filter((v: unknown): v is number => typeof v === 'number');
          }
          if (typeof finData.raw_status === 'string') {
            bridgeRawStatus = normalizeRawQualityStatus(finData.raw_status);
          } else if (typeof finData.quality_verdict === 'string') {
            const v = finData.quality_verdict.toLowerCase();
            bridgeRawStatus = v === 'valid' ? 'VALID' : v === 'unavailable' ? 'UNAVAILABLE' : 'QUALIFIED';
          }
          if (typeof finData.snr === 'number') bridgeSnr = Number(finData.snr.toFixed(2));
          if (typeof finData.drift_percent === 'number') bridgeDriftPct = Number(finData.drift_percent.toFixed(2));
          if (typeof finData.post_cv_percent === 'number' || typeof finData.pre_cv_percent === 'number') {
            const cvs = [finData.pre_cv_percent, finData.post_cv_percent].filter(
              (x): x is number => typeof x === 'number'
            );
            if (cvs.length > 0) bridgeCvPct = Number(Math.max(...cvs).toFixed(2));
          }
          if (Array.isArray(finData.reasons)) {
            bridgeReasons = finData.reasons.map(String);
          }
          if (finData.gate_config && typeof finData.gate_config === 'object') {
            const rawPreset = String(finData.gate_config.preset || '');
            const preset: QualityGatePreset =
              rawPreset === 'quiet_lab_strict' || rawPreset === 'real_world_desktop'
                ? rawPreset
                : 'custom';
            const validCv = Number(finData.gate_config.valid_max_cv_percent);
            const validDrift = Number(finData.gate_config.valid_max_drift_percent);
            if (Number.isFinite(validCv) && Number.isFinite(validDrift)) {
              bridgeGateThresholds = {
                preset,
                validMaxCvPercent: validCv,
                validMaxDriftPercent: validDrift
              };
            }
          }
          if (finData.phase_breakdown && typeof finData.phase_breakdown === 'object') {
            bridgePhaseBreakdown = normalizeBridgePhaseBreakdown(finData.phase_breakdown);
          }
          if (finData.sampling_stats && typeof finData.sampling_stats === 'object') {
            bridgeSamplingStats = {
              sampleCount: Number(finData.sampling_stats.sample_count || 0),
              requestedIntervalS:
                typeof finData.sampling_stats.requested_interval_s === 'number'
                  ? finData.sampling_stats.requested_interval_s
                  : null,
              actualIntervalMedianS:
                typeof finData.sampling_stats.actual_interval_median_s === 'number'
                  ? finData.sampling_stats.actual_interval_median_s
                  : null
            };
          }
          if (Array.isArray(finData.samples) && finData.samples.length > 0) {
            for (const item of finData.samples) {
              if (item && typeof item === 'object') {
                rawSamples.push({
                  seq: seq++,
                  monotonicMs: Math.round(Number(item.monotonic_s || 0) * 1000),
                  wallTimeUtc: String(item.timestamp_utc || new Date().toISOString()),
                  timestampUtc: typeof item.timestamp_utc === 'string' ? item.timestamp_utc : undefined,
                  actualIntervalS: typeof item.actual_interval_s === 'number' ? item.actual_interval_s : null,
                  requestedIntervalS:
                    typeof item.requested_interval_s === 'number' ? item.requested_interval_s : null,
                  counterId: typeof item.counter_id === 'string' ? item.counter_id : undefined,
                  watts: typeof item.power_w === 'number' ? item.power_w : null,
                  phase: 'decoding',
                  domain: this.mapBridgeDomain(item.method, item.domain),
                  tokensSoFar: finalStats?.eval_count || tokenCount
                });
              }
            }
          }
        }
      } catch {
        // Bridge finish failed; stays modelled
      }
    }

    if (protocolRecord.baselineProtocol === 'baseline_v2' && (!postMeans || postMeans.length === 0)) {
      postMeans = [0, 1, 2].map(() => Number((hardware.idleWatts + 0.3 + (Math.random() - 0.5) * 0.8).toFixed(2)));
      await new Promise(r => setTimeout(r, 200));
    }

    callbacks.onPhaseChange('completed');

    const baselineEvidence = evaluateBaselineSession({
      protocol: protocolRecord.baselineProtocol,
      hardware,
      envMode: protocolRecord.environmentMode,
      preBlockMeans: preMeans,
      postBlockMeans: postMeans
    });

    const isLiveMeter = measuredGrossJ !== undefined;
    const domain: EnergyDomain = isLiveMeter ? (bridgeInfo.domain || 'host_emi') : 'simulated_physics';

    const metrics = calculateBenchmarkMetrics({
      promptTokens,
      completionTokens,
      promptDurationMs,
      evalDurationMs,
      hardware,
      model,
      quant,
      gridRegion,
      baselineEvidence,
      domain,
      isLiveHardwareMeter: isLiveMeter,
      envMode: protocolRecord.environmentMode,
      measuredGrossJoulesOverride: measuredGrossJ,
      measuredGrossUncertaintyJ,
      measuredGrossUncertaintyQualifiedForGum: measuredGrossQualifiedForGum,
      measuredGrossCoverageK,
      measuredGrossUncertaintyMethod
    });

    const phaseBreakdown: PhaseBreakdownSummary =
      bridgePhaseBreakdown ||
      buildModelledPhaseBreakdown({
        phases: [
          ...(protocolRecord.isColdStart
            ? [{ phase: 'cold_load' as InferencePhase, durationS: coldLoadMeasuredMs / 1000, powerW: coldLoadWatts }]
            : []),
          ...(shouldRunWarmup
            ? [{ phase: 'warm_up' as InferencePhase, durationS: warmUpMeasuredMs / 1000, powerW: warmUpWatts }]
            : []),
          {
            phase: 'prefill',
            durationS: promptDurationMs / 1000,
            powerW: prefillWatts,
            tokens: promptTokens,
            ollamaReportedDurationS: finalStats?.prompt_eval_duration ? finalStats.prompt_eval_duration / 1e9 : null
          },
          {
            phase: 'decode',
            durationS: evalDurationMs / 1000,
            powerW: decodeWatts,
            tokens: completionTokens,
            ollamaReportedDurationS: finalStats?.eval_duration ? finalStats.eval_duration / 1e9 : null
          },
          ...(shouldRunTeardown
            ? [{ phase: 'teardown' as InferencePhase, durationS: teardownMeasuredMs / 1000, powerW: teardownWatts }]
            : [])
        ],
        baselineWatts: baselineEvidence.baselineWatts,
        baselineUncertaintyW: baselineEvidence.uncertaintyWatts,
        minReliableDurationS: domain === 'gpu_nvml' ? 1.0 : 0.15,
        note:
          markerFailures > 0
            ? 'phase_marker_unavailable_modelled_fallback'
            : 'ollama_live_timing_with_modelled_phase_power'
      });

    const qualityNotes: string[] = [
      'Tokens and nanosecond durations measured from live Ollama /api/generate.',
      isLiveMeter
        ? `Hardware energy measured via CasualWatt Sensor Bridge (${bridgeInfo.provider}).`
        : 'Power/Energy modelled from hardware profile (connect Sensor Bridge for physical RAPL/EMI).'
    ];
    if (bridgePhaseBreakdown?.conservationVerified) {
      qualityNotes.push('Per-phase counter checkpoints verified: exact energy conservation (sum == total).');
    } else if (markerFailures > 0) {
      qualityNotes.push('phase_marker_unavailable: fell back to modelled per-phase attribution.');
    }
    if (baselineEvidence.statusReason) qualityNotes.push(baselineEvidence.statusReason);
    for (const reason of bridgeReasons) {
      qualityNotes.push(`Gate: ${reason}`);
    }

    const rawStatus: RawQualityStatus = isLiveMeter
      ? (bridgeRawStatus || metrics.incrementalEnergy.status)
      : 'QUALIFIED';
    const qualityBadge = mapRawStatusToUiBadge(rawStatus);
    const now = Date.now();

    return {
      id: `live-${now}-${Math.random().toString(36).slice(2, 7)}`,
      runId: `run_${now.toString(36)}`,
      timestamp: now,
      wallTimeUtc: new Date(now).toISOString(),
      executionTarget: 'local_ollama',
      modelName: model.name,
      modelTag: model.tag,
      quantization: quant.name,
      hardware,
      gridRegion,
      promptText: prompt,
      responseSnippet: accumulatedText,
      isSimulated: false,
      sourceMode: isLiveMeter ? 'sensor_bridge_live' : 'ollama_live_modelled_power',
      rawStatus,
      qualityStatus: rawStatus,
      qualityBadge,
      qualityMetrics: {
        snr: bridgeSnr,
        driftPercent: bridgeDriftPct,
        cvPercent: bridgeCvPct,
        quiescenceReady: sessionQuiescence?.quiet_ready,
        gateThresholds: bridgeGateThresholds,
        reasons: bridgeReasons.length > 0 ? bridgeReasons : qualityNotes
      },
      qualityNotes,
      protocolRecord,
      baselineEvidence,
      rawSamples,
      powerHistory,
      phaseBreakdown,
      operationalProvenance: {
        executionMode: 'live_interactive',
        webServerActive: true,
        uiActive: true,
        environmentMode: protocolRecord.environmentMode,
        baselineProtocol: protocolRecord.baselineProtocol,
        bridgeSamplingStats
      },
      ...metrics
    };
  }

  private static async runSimulatedInference(params: {
    prompt: string;
    model: OllamaModelInfo;
    hardware: HardwareProfile;
    quant: QuantizationLevel;
    gridRegion: CarbonGridRegion;
    protocolRecord: ExperimentProtocolRecord;
    callbacks: StreamProgressCallback;
  }): Promise<BenchmarkResult> {
    const { prompt, model, hardware, quant, gridRegion, protocolRecord, callbacks } = params;

    const estimatedSpeeds = estimateTokenSpeed(model, hardware, quant, protocolRecord.environmentMode);
    const coldLoadWatts = calculatePowerDrawWatts(hardware, 'cold_load', model, quant, protocolRecord.environmentMode);
    const warmUpWatts = calculatePowerDrawWatts(hardware, 'warm_up', model, quant, protocolRecord.environmentMode);
    const prefillWatts = calculatePowerDrawWatts(hardware, 'prefill', model, quant, protocolRecord.environmentMode);
    const decodeWatts = calculatePowerDrawWatts(hardware, 'decode', model, quant, protocolRecord.environmentMode);
    const teardownWatts = calculatePowerDrawWatts(hardware, 'teardown', model, quant, protocolRecord.environmentMode);

    const rawSamples: RawSample[] = [];
    const powerHistory: { timestamp: number; watts: number; tokens: number; phase?: string }[] = [];
    let seq = 0;

    callbacks.onPhaseChange('baseline_pre');
    callbacks.onPowerTick(hardware.idleWatts, 0, 0);
    await new Promise(r => setTimeout(r, 220));

    const simSessionStart = performance.now();
    // Physics-scaled durations for cold_load (~1.4s-3.5s depending on model size), warm_up (~0.55s), teardown
    const simulatedColdLoadS = Math.max(0.8, Math.min(4.5, (model.memorySizeGB || 4) * 0.35));
    const simulatedWarmUpS = 0.55;
    const shouldRunWarmup = Boolean(protocolRecord.includeWarmup);
    const shouldRunTeardown = Boolean(protocolRecord.includeTeardown);
    const simulatedTeardownS = Math.max(0.5, Number(protocolRecord.teardownPowerTailS ?? 2.0));

    if (protocolRecord.isColdStart) {
      callbacks.onPhaseChange('cold_load');
      callbacks.onPowerTick(coldLoadWatts, 0, Math.round(performance.now() - simSessionStart));
      powerHistory.push({
        timestamp: Math.round(performance.now() - simSessionStart),
        watts: coldLoadWatts,
        tokens: 0,
        phase: 'cold_load'
      });
      rawSamples.push({
        seq: seq++,
        monotonicMs: Math.round(performance.now()),
        wallTimeUtc: new Date().toISOString(),
        watts: coldLoadWatts,
        phase: 'cold_load',
        domain: 'simulated_physics',
        tokensSoFar: 0
      });
      await new Promise(r => setTimeout(r, 340));
    }

    if (shouldRunWarmup) {
      callbacks.onPhaseChange('warmup');
      callbacks.onPowerTick(warmUpWatts, 0, Math.round(performance.now() - simSessionStart));
      powerHistory.push({
        timestamp: Math.round(performance.now() - simSessionStart),
        watts: warmUpWatts,
        tokens: 0,
        phase: 'warm_up'
      });
      rawSamples.push({
        seq: seq++,
        monotonicMs: Math.round(performance.now()),
        wallTimeUtc: new Date().toISOString(),
        watts: warmUpWatts,
        phase: 'warmup',
        domain: 'simulated_physics',
        tokensSoFar: 0
      });
      await new Promise(r => setTimeout(r, 240));
    }

    const promptTokens = Math.max(8, Math.round(prompt.length / 3.8));
    const promptDurationMs = Math.round((promptTokens / estimatedSpeeds.promptTokensPerSec) * 1000);

    callbacks.onPhaseChange('prefilling');
    callbacks.onPowerTick(prefillWatts, 0, Math.round(performance.now() - simSessionStart));
    powerHistory.push({
      timestamp: Math.round(performance.now() - simSessionStart),
      watts: prefillWatts,
      tokens: 0,
      phase: 'prefill'
    });
    rawSamples.push({
      seq: seq++,
      monotonicMs: Math.round(performance.now()),
      wallTimeUtc: new Date().toISOString(),
      watts: prefillWatts,
      phase: 'prefill',
      domain: 'simulated_physics',
      tokensSoFar: 0
    });

    await new Promise(r => setTimeout(r, Math.min(480, Math.max(80, promptDurationMs))));

    callbacks.onPhaseChange('decoding');
    const responseTokens = generateSimulatedResponse(prompt, model);
    let accumulatedText = '';
    const startTime = performance.now();
    const msPerToken = Math.max(12, Math.round(1000 / estimatedSpeeds.genTokensPerSec));

    let tokenIndex = 0;
    while (tokenIndex < responseTokens.length) {
      const token = responseTokens[tokenIndex];
      accumulatedText += token;
      tokenIndex++;

      callbacks.onToken(token, accumulatedText);

      const elapsed = performance.now() - simSessionStart;
      const noiseScale = protocolRecord.environmentMode === 'quiet_lab' ? 1.5 : 4.2;
      const jitter = (Math.random() - 0.5) * noiseScale;
      const currentWatts = Math.max(hardware.idleWatts, Number((decodeWatts + jitter).toFixed(1)));

      if (tokenIndex % 3 === 0 || tokenIndex === responseTokens.length) {
        callbacks.onPowerTick(currentWatts, tokenIndex, elapsed);
        powerHistory.push({
          timestamp: Math.round(elapsed),
          watts: currentWatts,
          tokens: tokenIndex,
          phase: 'decoding'
        });
        rawSamples.push({
          seq: seq++,
          monotonicMs: Math.round(performance.now()),
          wallTimeUtc: new Date().toISOString(),
          watts: currentWatts,
          phase: 'decoding',
          domain: 'simulated_physics',
          tokensSoFar: tokenIndex
        });
      }

      await new Promise(r => setTimeout(r, msPerToken));
    }

    const totalGenMs = performance.now() - startTime;

    if (shouldRunTeardown) {
      callbacks.onPhaseChange('teardown');
      const tdElapsed = performance.now() - simSessionStart;
      callbacks.onPowerTick(teardownWatts, tokenIndex, tdElapsed);
      powerHistory.push({
        timestamp: Math.round(tdElapsed),
        watts: teardownWatts,
        tokens: tokenIndex,
        phase: 'teardown'
      });
      rawSamples.push({
        seq: seq++,
        monotonicMs: Math.round(performance.now()),
        wallTimeUtc: new Date().toISOString(),
        watts: teardownWatts,
        phase: 'teardown',
        domain: 'simulated_physics',
        tokensSoFar: tokenIndex
      });
      await new Promise(r => setTimeout(r, 260));
      const tailW = Number((hardware.idleWatts + (teardownWatts - hardware.idleWatts) * 0.35).toFixed(1));
      powerHistory.push({
        timestamp: Math.round(performance.now() - simSessionStart),
        watts: tailW,
        tokens: tokenIndex,
        phase: 'teardown'
      });
    }

    if (protocolRecord.baselineProtocol === 'baseline_v2') {
      callbacks.onPhaseChange('baseline_post');
      callbacks.onPowerTick(hardware.idleWatts, tokenIndex, performance.now() - simSessionStart);
      await new Promise(r => setTimeout(r, 180));
    }

    callbacks.onPhaseChange('completed');
    const completionTokens = responseTokens.length;

    const baselineEvidence = evaluateBaselineSession({
      protocol: protocolRecord.baselineProtocol,
      hardware,
      envMode: protocolRecord.environmentMode
    });

    const metrics = calculateBenchmarkMetrics({
      promptTokens,
      completionTokens,
      promptDurationMs,
      evalDurationMs: Math.round(totalGenMs),
      hardware,
      model,
      quant,
      gridRegion,
      baselineEvidence,
      domain: 'simulated_physics',
      isLiveHardwareMeter: false,
      envMode: protocolRecord.environmentMode
    });

    const phaseBreakdown = buildModelledPhaseBreakdown({
      phases: [
        ...(protocolRecord.isColdStart
          ? [{ phase: 'cold_load' as InferencePhase, durationS: simulatedColdLoadS, powerW: coldLoadWatts }]
          : []),
        ...(shouldRunWarmup
          ? [{ phase: 'warm_up' as InferencePhase, durationS: simulatedWarmUpS, powerW: warmUpWatts }]
          : []),
        {
          phase: 'prefill',
          durationS: promptDurationMs / 1000,
          powerW: prefillWatts,
          tokens: promptTokens
        },
        {
          phase: 'decode',
          durationS: totalGenMs / 1000,
          powerW: decodeWatts,
          tokens: completionTokens
        },
        ...(shouldRunTeardown
          ? [{ phase: 'teardown' as InferencePhase, durationS: simulatedTeardownS, powerW: teardownWatts }]
          : [])
      ],
      baselineWatts: baselineEvidence.baselineWatts,
      baselineUncertaintyW: baselineEvidence.uncertaintyWatts,
      minReliableDurationS: 0.15,
      note: 'simulated_physics_modelled_phase_profile'
    });

    const qualityNotes: string[] = [
      'Physics simulation mode (simulated_physics): tokens & wattage are modelled, not read from physical OS counters.'
    ];
    if (protocolRecord.isColdStart) {
      qualityNotes.push('Cold-start weight load phase isolated from decoding energy.');
    }
    if (shouldRunWarmup) {
      qualityNotes.push('Warm-up diagnostic phase recorded and excluded from marginal inference cost.');
    }
    if (shouldRunTeardown) {
      qualityNotes.push(`Teardown unload + ${simulatedTeardownS.toFixed(1)}s power-tail isolated before baseline_post.`);
    }
    if (baselineEvidence.statusReason) qualityNotes.push(baselineEvidence.statusReason);

    const rawStatus: RawQualityStatus =
      metrics.incrementalEnergy.status === 'INCONCLUSIVE' ? 'INCONCLUSIVE' : 'QUALIFIED';
    const qualityBadge = mapRawStatusToUiBadge(rawStatus);
    const driftPct =
      baselineEvidence.preMeanWatts > 0 && baselineEvidence.driftWatts !== null
        ? Number(((baselineEvidence.driftWatts / baselineEvidence.preMeanWatts) * 100).toFixed(2))
        : null;
    const snr =
      metrics.incrementalEnergy.uncertaintyJ && metrics.incrementalEnergy.uncertaintyJ > 0 && metrics.incrementalEnergy.joules !== null
        ? Number((metrics.incrementalEnergy.joules / metrics.incrementalEnergy.uncertaintyJ).toFixed(2))
        : null;

    const now = Date.now();
    return {
      id: `sim-${now}-${Math.random().toString(36).slice(2, 7)}`,
      runId: `run_${now.toString(36)}`,
      timestamp: now,
      wallTimeUtc: new Date(now).toISOString(),
      executionTarget: 'local_ollama',
      modelName: model.name,
      modelTag: model.tag,
      quantization: quant.name,
      hardware,
      gridRegion,
      promptText: prompt,
      responseSnippet: accumulatedText,
      isSimulated: true,
      sourceMode: 'simulator',
      rawStatus,
      qualityStatus: rawStatus,
      qualityBadge,
      qualityMetrics: {
        snr,
        driftPercent: driftPct,
        cvPercent: null,
        gateThresholds: protocolRecord.qualityGate,
        reasons: qualityNotes
      },
      qualityNotes,
      protocolRecord,
      baselineEvidence,
      rawSamples,
      powerHistory,
      phaseBreakdown,
      ...metrics
    };
  }

  /**
   * Persists a result / suite scorecard / comparison report to disk via Express `/api/results`,
   * and optionally mirrors to Python Sensor Bridge `/results` if connected.
   */
  static async persistResultFile(
    payload: Record<string, unknown>,
    bridgeHost?: string
  ): Promise<{ fileId?: string; bridgeFileId?: string; savedAtUtc?: string }> {
    let fileId: string | undefined;
    let savedAtUtc: string | undefined;
    let bridgeFileId: string | undefined;

    try {
      const res = await fetch('/api/results', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        const parsed = await this.parseJsonResponse<{ fileId?: string; savedAtUtc?: string }>(res);
        if (parsed.okJson && parsed.data) {
          fileId = parsed.data.fileId;
          savedAtUtc = parsed.data.savedAtUtc;
        }
      }
    } catch {
      // ignore if server unreachable
    }

    if (bridgeHost) {
      try {
        const bRes = await fetch(`${bridgeHost.replace(/\/$/, '')}/results`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        if (bRes.ok) {
          const parsed = await this.parseJsonResponse<{ file_id?: string }>(bRes);
          if (parsed.okJson && parsed.data) {
            bridgeFileId = parsed.data.file_id;
          }
        }
      } catch {
        // optional mirror
      }
    }

    return { fileId, bridgeFileId, savedAtUtc };
  }

  static async listSavedResults(bridgeHost?: string): Promise<SavedResultSummary[]> {
    const combined: SavedResultSummary[] = [];
    try {
      const res = await fetch('/api/results');
      if (res.ok) {
        const parsed = await this.parseJsonResponse<{ results?: Array<Omit<SavedResultSummary, 'source'>> }>(res);
        if (parsed.okJson && Array.isArray(parsed.data?.results)) {
          for (const item of parsed.data.results) {
            combined.push({ ...item, source: 'server' });
          }
        }
      }
    } catch {
      // ignore
    }

    if (bridgeHost) {
      try {
        const bRes = await fetch(`${bridgeHost.replace(/\/$/, '')}/results`);
        if (bRes.ok) {
          const bData = await bRes.json();
          if (Array.isArray(bData.results)) {
            for (const item of bData.results) {
              const fid = String(item.file_id || '');
              if (!combined.some((x) => x.fileId === fid)) {
                combined.push({
                  fileId: fid,
                  fileName: String(item.file_name || `${fid}.json`),
                  savedAtUtc: String(item.saved_at_utc || ''),
                  reportKind: String(item.kind || 'single_run'),
                  title: String(item.title || fid),
                  qualityBadge: item.quality_verdict,
                  rawStatus: item.raw_status,
                  sizeBytes: Number(item.size_bytes || 0),
                  source: 'bridge'
                });
              }
            }
          }
        }
      } catch {
        // bridge optional
      }
    }

    return combined;
  }

  static async loadSavedResult(
    fileId: string,
    source: 'server' | 'bridge',
    bridgeHost?: string
  ): Promise<Record<string, unknown> | null> {
    try {
      if (source === 'bridge' && bridgeHost) {
        const res = await fetch(`${bridgeHost.replace(/\/$/, '')}/results/${encodeURIComponent(fileId)}`);
        if (res.ok) {
          const parsed = await this.parseJsonResponse<Record<string, unknown>>(res);
          return parsed.okJson ? parsed.data : null;
        }
      }
      const res = await fetch(`/api/results/${encodeURIComponent(fileId)}`);
      if (res.ok) {
        const parsed = await this.parseJsonResponse<Record<string, unknown>>(res);
        return parsed.okJson ? parsed.data : null;
      }
      return null;
    } catch {
      return null;
    }
  }

  static async evaluateCodeInSandbox(params: {
    code: string;
    entryPoint: string;
    tests: Array<{ input: unknown[]; expectedOutput?: unknown; expectedException?: string }>;
    timeoutSeconds?: number;
  }): Promise<{
    executed: boolean;
    indeterminate: boolean;
    passed: boolean;
    passedCount: number;
    totalCount: number;
    details: Array<{ index: number; passed: boolean; error?: string }>;
    error?: string | null;
  }> {
    try {
      const res = await fetch('/api/evaluate/code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          language: 'python',
          code: params.code,
          entryPoint: params.entryPoint,
          tests: params.tests,
          timeoutSeconds: params.timeoutSeconds ?? 3
        })
      });
      const parsed = await this.parseJsonResponse<Record<string, unknown>>(res);
      if (!parsed.okJson || parsed.isHtml || !parsed.data) {
        return {
          executed: false,
          indeterminate: true,
          passed: false,
          passedCount: 0,
          totalCount: params.tests.length,
          details: [],
          error: 'Isolated Python sandbox unavailable in static preview'
        };
      }
      const d = parsed.data;
      return {
        executed: Boolean(d.executed),
        indeterminate: Boolean(d.indeterminate),
        passed: Boolean(d.passed),
        passedCount: Number(d.passedCount || 0),
        totalCount: Number(d.totalCount || params.tests.length),
        details: Array.isArray(d.details) ? (d.details as Array<{ index: number; passed: boolean; error?: string }>) : [],
        error: typeof d.error === 'string' ? d.error : null
      };
    } catch (err) {
      return {
        executed: false,
        indeterminate: true,
        passed: false,
        passedCount: 0,
        totalCount: params.tests.length,
        details: [],
        error: err instanceof Error ? err.message : 'Sandbox request failed'
      };
    }
  }
}

function generateSimulatedResponse(prompt: string, model: OllamaModelInfo): string[] {
  const isReasoning = model.category === 'reasoning';
  const isCode = model.category === 'code' || /code|python|function|javascript|react/i.test(prompt);
  const isJson = /json/i.test(prompt);

  let fullText = '';

  if (isJson) {
    fullText = JSON.stringify(
      {
        cpu: 'AMD Ryzen 7 7840U',
        gpu: 'Integrated 780M',
        tdp_watts: 28,
        memory_bandwidth_gbs: 102.4,
        domain: model.isCloud ? 'cloud_server' : 'host_emi',
        local_domain: 'host_rapl',
        cloud_domain: 'cloud_server',
        network_domain: 'network_nic',
        gross_j: 42.5,
        baseline_w: 14.2,
        status: 'QUALIFIED'
      },
      null,
      2
    );
  } else if (isReasoning) {
    fullText =
      `<think>\n` +
      `Metrology Protocol Evaluation for "${prompt.slice(0, 45)}..."\n` +
      `1. Model footprint: ${model.parameterLabel} (${model.memorySizeGB} GB).\n` +
      `2. Separating cold_load, warmup, prefill, and decoding boundaries.\n` +
      `3. Applying Baseline v2 pre/post drift check (zero-clamp prohibited).\n` +
      `</think>\n\n` +
      `Based on systematic Bayesian and physics evaluation (2/3 probability when switching):\n\n` +
      `• Bandwidth Physics: Autoregressive decoding streams ${model.memorySizeGB} GB of weights per token.\n` +
      `• Metrological Rigor: Incremental energy (E_inc) subtracts session-matched pre/post baseline without clamping negative drift.\n` +
      `• Result: ${model.name} preserves typed boundaries and predictable energy per token.`;
  } else if (isCode) {
    fullText =
      `\`\`\`python\n` +
      `# CasualWatt Typed Incremental Energy (Zero-Clamp Invariant)\n` +
      `def quicksort_inplace(arr: list[int], lo: int = 0, hi: int | None = None) -> list[int]:\n` +
      `    if hi is None:\n` +
      `        hi = len(arr) - 1\n` +
      `    if lo < hi:\n` +
      `        pivot = arr[hi]\n` +
      `        i = lo\n` +
      `        for j in range(lo, hi):\n` +
      `            if arr[j] <= pivot:\n` +
      `                arr[i], arr[j] = arr[j], arr[i]\n` +
      `                i += 1\n` +
      `        arr[i], arr[hi] = arr[hi], arr[i]\n` +
      `        quicksort_inplace(arr, lo, i - 1)\n` +
      `        quicksort_inplace(arr, i + 1, hi)\n` +
      `    return arr\n` +
      `\`\`\`\n\n` +
      `Generated with ${model.name} (average O(n log n) time complexity).`;
  } else {
    fullText =
      `CasualWatt Analysis (${model.name}):\n\n` +
      `For "${prompt.slice(0, 50)}", incremental energy E_inc is derived from baseline pre/post drift without clamping negative drift values to zero. ` +
      `Three actionable sustainability principles: right-size quantization, enforce queue=1 isolation, and measure before optimizing.`;
  }

  const tokens: string[] = [];
  const words = fullText.split(/(\s+|[.,;:\n(){}\[\]`])/);
  for (const part of words) {
    if (part) tokens.push(part);
  }
  return tokens;
}
