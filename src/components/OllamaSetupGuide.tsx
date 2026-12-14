import React, { useState } from 'react';
import {
  Terminal,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Copy,
  Check,
  Server,
  Shield,
  Activity,
  Cpu,
  BatteryCharging,
  XCircle
} from 'lucide-react';
import { Language, OllamaServerConfig } from '../types';
import { OllamaService } from '../services/ollamaService';
import { LlamaServerControlCard } from './LlamaServerControlCard';

interface OllamaSetupGuideProps {
  lang: Language;
  serverConfig: OllamaServerConfig;
  isStartingBridge?: boolean;
  isStartingOllama?: boolean;
  onAutoConnectBridge?: () => Promise<{ ok: boolean; error?: string }>;
  onAutoConnectOllama?: () => Promise<{ ok: boolean; error?: string; suggestion?: string }>;
  onUpdateHost: (host: string) => void;
  onUpdateBridgeHost: (bridgeHost: string) => void;
  onRefreshConnection: () => void;
}

export const OllamaSetupGuide: React.FC<OllamaSetupGuideProps> = ({
  lang,
  serverConfig,
  isStartingBridge = false,
  isStartingOllama = false,
  onAutoConnectBridge,
  onAutoConnectOllama,
  onUpdateHost,
  onUpdateBridgeHost
}) => {
  const [testHost, setTestHost] = useState(serverConfig.host);
  const [testBridgeHost, setTestBridgeHost] = useState(serverConfig.sensorBridgeHost);
  const [isTesting, setIsTesting] = useState(false);
  const [bridgeActionError, setBridgeActionError] = useState<string | null>(null);
  const [ollamaActionMsg, setOllamaActionMsg] = useState<{ error: string; suggestion?: string } | null>(null);
  const [testStatus, setTestStatus] = useState<{
    ok: boolean;
    msg: string;
    models?: string[];
    bridgeMsg?: string;
  } | null>(null);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);

  const handleAutoStartBridge = async () => {
    if (!onAutoConnectBridge) return;
    setBridgeActionError(null);
    const res = await onAutoConnectBridge();
    if (!res.ok) {
      setBridgeActionError(
        res.error ||
          (lang === 'it'
            ? 'Impossibile avviare il Sensor Bridge automaticamente.'
            : 'Could not auto-start Sensor Bridge.')
      );
    }
  };

  const handleAutoStartOllama = async () => {
    if (!onAutoConnectOllama) return;
    setOllamaActionMsg(null);
    const res = await onAutoConnectOllama();
    if (!res.ok) {
      setOllamaActionMsg({
        error:
          res.error ||
          (lang === 'it'
            ? 'Impossibile avviare Ollama automaticamente.'
            : 'Could not auto-start Ollama.'),
        suggestion: res.suggestion
      });
    }
  };

  const copyToClipboard = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedCmd(id);
    setTimeout(() => setCopiedCmd(null), 2000);
  };

  const handleTestConnection = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsTesting(true);
    setTestStatus(null);

    const [res, bridgeRes] = await Promise.all([
      OllamaService.checkConnection(testHost),
      OllamaService.checkSensorBridge(testBridgeHost)
    ]);

    setIsTesting(false);
    onUpdateBridgeHost(testBridgeHost);

    const bridgeMsg = bridgeRes.ok
      ? `Sensor Bridge active (${bridgeRes.provider} / ${bridgeRes.domain})`
      : 'Sensor Bridge offline or no physical sensor available (UI uses physics model)';

    if (res.ok) {
      onUpdateHost(testHost);
      setTestStatus({
        ok: true,
        msg: `Connected to Ollama ${res.version || ''}. Found ${res.models.length} installed model(s).`,
        models: res.models,
        bridgeMsg
      });
    } else {
      setTestStatus({
        ok: false,
        msg: res.error || 'Connection failed. Check CORS configuration and port.',
        bridgeMsg
      });
    }
  };

  const capabilitiesEntries = Object.entries(serverConfig.bridgeCapabilities || {}).filter(
    ([, cap]) => Boolean(cap && typeof cap === 'object')
  );
  const quiescence = OllamaService.normalizeQuiescenceReport(serverConfig.bridgeQuiescence);

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      {/* Top Banner & Connection Forms */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-4">
            <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center shrink-0 text-emerald-400">
              <Server className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-lg font-black text-white">
                {lang === 'it' ? 'Connessione Ollama Locale & Sensor Bridge Python' : 'Local Ollama & Python Sensor Bridge Setup'}
              </h2>
              <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                {lang === 'it'
                  ? 'Collega questa UI sia al tuo Ollama locale (modelli e token reali) sia al Bridge Python CasualWatt (Windows EMI, Linux RAPL, NVIDIA NVML/DCGM, AMD hwmon/ADL, audit Quiescence).'
                  : 'Connect this UI to your local Ollama daemon and the CasualWatt Python Sensor Bridge (Windows EMI, Linux RAPL, NVIDIA NVML/DCGM, AMD hwmon/ADL, Quiescence audit).'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {onAutoConnectOllama && (
              <button
                type="button"
                onClick={() => void handleAutoStartOllama()}
                disabled={isStartingOllama}
                className={`shrink-0 flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer disabled:opacity-60 ${
                  serverConfig.isConnected
                    ? 'bg-emerald-950/70 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-900/60'
                    : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 shadow-lg shadow-emerald-500/20'
                }`}
              >
                {isStartingOllama ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Server className="w-3.5 h-3.5" />
                )}
                <span>
                  {isStartingOllama
                    ? lang === 'it'
                      ? 'Avvio Ollama...'
                      : 'Starting Ollama...'
                    : serverConfig.isConnected
                      ? lang === 'it'
                        ? `Ollama Connesso (${(serverConfig.availableModels || []).length})`
                        : `Ollama Connected (${(serverConfig.availableModels || []).length})`
                      : lang === 'it'
                        ? 'Avvia & Connetti Ollama'
                        : 'Start & Connect Ollama'}
                </span>
              </button>
            )}

            {onAutoConnectBridge && (
              <button
                type="button"
                onClick={() => void handleAutoStartBridge()}
                disabled={isStartingBridge}
                className={`shrink-0 flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer disabled:opacity-60 ${
                  serverConfig.sensorBridgeConnected
                    ? 'bg-teal-950/70 border border-teal-500/40 text-teal-300 hover:bg-teal-900/60'
                    : 'bg-teal-500 hover:bg-teal-400 text-slate-950 shadow-lg shadow-teal-500/20'
                }`}
              >
                {isStartingBridge ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Activity className="w-3.5 h-3.5" />
                )}
                <span>
                  {isStartingBridge
                    ? lang === 'it'
                      ? 'Avvio Bridge...'
                      : 'Starting Bridge...'
                    : serverConfig.sensorBridgeConnected
                      ? lang === 'it'
                        ? 'Bridge Connesso (Ri-verifica)'
                        : 'Bridge Connected (Re-probe)'
                      : lang === 'it'
                        ? 'Avvia & Connetti Bridge'
                        : 'Start & Connect Bridge'}
                </span>
              </button>
            )}
          </div>
        </div>

        {bridgeActionError && (
          <div className="mt-4 p-3 rounded-xl border border-amber-500/40 bg-amber-950/40 text-amber-200 text-xs flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400" />
            <span className="font-mono">{bridgeActionError}</span>
          </div>
        )}

        {(ollamaActionMsg || serverConfig.ollamaDiagnostic) && (
          <div className="mt-4 p-3.5 rounded-xl border border-amber-500/40 bg-amber-950/40 text-amber-200 text-xs flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400 mt-0.5" />
            <div className="space-y-1">
              <div className="font-semibold">
                {ollamaActionMsg?.error || serverConfig.ollamaDiagnostic?.message}
              </div>
              {(ollamaActionMsg?.suggestion || serverConfig.ollamaDiagnostic?.suggestion) && (
                <div className="text-amber-300/90 leading-relaxed">
                  <span className="font-semibold">{lang === 'it' ? 'Suggerimento:' : 'Suggestion:'}</span>{' '}
                  {ollamaActionMsg?.suggestion || serverConfig.ollamaDiagnostic?.suggestion}
                </div>
              )}
            </div>
          </div>
        )}

        <form onSubmit={handleTestConnection} className="mt-6 pt-5 border-t border-slate-800 grid grid-cols-1 sm:grid-cols-12 gap-3">
          <div className="sm:col-span-5">
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 mb-1">
              Ollama Daemon Host
            </label>
            <input
              type="text"
              value={testHost}
              onChange={(e) => setTestHost(e.target.value)}
              placeholder="http://localhost:11434"
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2 text-xs font-mono text-white focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div className="sm:col-span-5">
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 mb-1">
              CasualWatt Sensor Bridge (/api/bridge proxy)
            </label>
            <input
              type="text"
              value={testBridgeHost}
              onChange={(e) => setTestBridgeHost(e.target.value)}
              placeholder="/api/bridge"
              className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2 text-xs font-mono text-white focus:outline-none focus:border-teal-500"
            />
          </div>

          <div className="sm:col-span-2 flex items-end">
            <button
              type="submit"
              disabled={isTesting}
              className="w-full flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 text-xs font-bold shadow-lg shadow-emerald-500/20 transition-all h-[34px]"
            >
              {isTesting ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              Test
            </button>
          </div>
        </form>

        {testStatus && (
          <div className={`mt-4 p-4 rounded-xl border text-xs flex items-start gap-3 ${
            testStatus.ok ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-300' : 'bg-rose-950/40 border-rose-500/40 text-rose-300'
          }`}>
            {testStatus.ok ? <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" /> : <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />}
            <div>
              <p className="font-semibold">{testStatus.msg}</p>
              {testStatus.bridgeMsg && <p className="text-[11px] opacity-90 mt-1 font-mono">{testStatus.bridgeMsg}</p>}
              {testStatus.models && testStatus.models.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {testStatus.models.map(m => (
                    <span key={m} className="px-2 py-0.5 rounded bg-emerald-900/60 text-emerald-200 text-[10px] font-mono">
                      {m}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Automatic llama-server Launcher (llama.cpp GBNF / llguidance) */}
      <LlamaServerControlCard
        lang={lang}
        installedOllamaModels={serverConfig.availableModels || []}
        variant="full"
      />

      {/* Live Capability Matrix & Quiescence Audit */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <Cpu className="w-4 h-4 text-emerald-400" />
              {lang === 'it' ? 'Matrice Capacità Sensori (Bridge /probe)' : 'Hardware Capability Matrix (Bridge /probe)'}
            </h3>
            <span className={`px-2 py-0.5 rounded text-[11px] font-mono border ${
              serverConfig.sensorBridgeConnected
                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                : 'bg-slate-800 text-slate-400 border-slate-700'
            }`}>
              {serverConfig.sensorBridgeConnected ? 'LIVE BRIDGE' : 'OFFLINE'}
            </span>
          </div>

          {capabilitiesEntries.length > 0 ? (
            <div className="overflow-x-auto border border-slate-800 rounded-xl">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-950 text-[10px] uppercase text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="px-3 py-2">Channel</th>
                    <th className="px-3 py-2">Method</th>
                    <th className="px-3 py-2">Domain</th>
                    <th className="px-3 py-2">Unit</th>
                    <th className="px-3 py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 font-mono text-[11px]">
                  {capabilitiesEntries.map(([channel, cap]) => (
                    <tr key={channel} className="bg-slate-950/40">
                      <td className="px-3 py-2 font-bold text-slate-200">{channel}</td>
                      <td className="px-3 py-2 text-teal-300">{cap.method}</td>
                      <td className="px-3 py-2 text-slate-300">{cap.domain}</td>
                      <td className="px-3 py-2 text-slate-400">{cap.unit || '—'}</td>
                      <td className="px-3 py-2">
                        {cap.available ? (
                          <span className="inline-flex items-center gap-1 text-emerald-400 font-bold">
                            <CheckCircle2 className="w-3.5 h-3.5" /> READY
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-slate-400" title={cap.reason || 'Unavailable'}>
                            <XCircle className="w-3.5 h-3.5 text-rose-400" /> {cap.reason || 'unavailable'}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-4 text-xs text-slate-400 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <span>
                {lang === 'it'
                  ? 'Avvia il Sensor Bridge Python per popolare la matrice dei canali fisici (host_emi, host_rapl, gpu_nvml, dcgm, amdgpu_hwmon, windows_adl).'
                  : 'Start the Python Sensor Bridge to inspect live physical telemetry channels (host_emi, host_rapl, gpu_nvml, dcgm, amdgpu_hwmon, windows_adl).'}
              </span>
              {onAutoConnectBridge && (
                <button
                  type="button"
                  onClick={() => void handleAutoStartBridge()}
                  disabled={isStartingBridge}
                  className="shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-500 hover:bg-teal-400 disabled:opacity-50 text-slate-950 font-bold text-xs cursor-pointer"
                >
                  {isStartingBridge ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Activity className="w-3.5 h-3.5" />}
                  {lang === 'it' ? 'Connetti ora' : 'Connect now'}
                </button>
              )}
            </div>
          )}
        </div>

        <div className="lg:col-span-5 bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl space-y-4">
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <BatteryCharging className="w-4 h-4 text-teal-400" />
            {lang === 'it' ? 'Audit Quiescence Sistema' : 'System Quiescence Audit'}
          </h3>

          {quiescence ? (
            <div className="space-y-3 text-xs">
              <div className={`p-3 rounded-xl border font-semibold flex items-center justify-between ${
                quiescence.quiet_ready
                  ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-300'
                  : 'bg-amber-950/40 border-amber-500/40 text-amber-300'
              }`}>
                <span>quiet_ready ({quiescence.mode || 'quiet_lab'})</span>
                <span className="font-mono font-bold">{quiescence.quiet_ready ? 'TRUE' : 'FALSE'}</span>
              </div>

              <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                  <span className="text-slate-400 block text-[10px]">AC Power</span>
                  <span className="text-white font-bold">
                    {quiescence.ac_power === null || quiescence.ac_power === undefined
                      ? 'Unknown'
                      : quiescence.ac_power
                        ? 'AC Connected'
                        : 'On Battery!'}
                  </span>
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                  <span className="text-slate-400 block text-[10px]">CPU Idle Noise</span>
                  <span className="text-white font-bold">
                    {typeof quiescence.cpu_busy_pct === 'number' && Number.isFinite(quiescence.cpu_busy_pct)
                      ? `${quiescence.cpu_busy_pct.toFixed(1)}%`
                      : 'Unknown'}
                  </span>
                </div>
              </div>

              {quiescence.active_power_plan && (
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 font-mono text-[11px]">
                  <span className="text-slate-400 block text-[10px]">Active Power Plan</span>
                  <span className="text-teal-300">{quiescence.active_power_plan}</span>
                </div>
              )}

              {Array.isArray(quiescence.blockers) && quiescence.blockers.length > 0 && (
                <ul className="space-y-1 text-[11px] text-rose-300 bg-rose-950/30 border border-rose-500/30 rounded-xl p-3">
                  {quiescence.blockers.map((b, i) => (
                    <li key={i}>• Blocker: {b}</li>
                  ))}
                </ul>
              )}

              {Array.isArray(quiescence.warnings) && quiescence.warnings.length > 0 && (
                <ul className="space-y-1 text-[11px] text-amber-300 bg-amber-950/30 border border-amber-500/30 rounded-xl p-3">
                  {quiescence.warnings.map((w, i) => (
                    <li key={i}>• {w}</li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-4 text-xs text-slate-400">
              {lang === 'it'
                ? 'Dati di quiescenza non disponibili finché il Bridge non risponde su /probe.'
                : 'Quiescence diagnostics appear once the Python Bridge answers /probe.'}
            </div>
          )}
        </div>
      </div>

      {/* Network Bind, Proxy /api/bridge & Headless Benchmark Mode */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <Activity className="w-4 h-4 text-teal-400" />
            {lang === 'it'
              ? 'Rete Local-First (127.0.0.1), Proxy /api/bridge e Modalità Headless'
              : 'Local-First Bind (127.0.0.1), /api/bridge Proxy & Headless Mode'}
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => copyToClipboard('PYTHONPATH=casualwatt_core/src python3 -m casualwatt.cli bridge --host 127.0.0.1 --port 8765', 'bridge-cli')}
              className="text-slate-300 hover:text-white flex items-center gap-1.5 px-3 py-1 bg-slate-950 rounded-lg border border-slate-800 font-mono text-[11px]"
            >
              {copiedCmd === 'bridge-cli' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedCmd === 'bridge-cli' ? 'Copied' : 'Copy Bridge CLI'}
            </button>
            <button
              type="button"
              onClick={() => copyToClipboard('npm run benchmark:headless -- --no-ui --mode single --model llama3.2:1b --baseline-protocol baseline-v2', 'headless-cli')}
              className="text-emerald-300 hover:text-white flex items-center gap-1.5 px-3 py-1 bg-slate-950 rounded-lg border border-emerald-500/40 font-mono text-[11px]"
            >
              {copiedCmd === 'headless-cli' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedCmd === 'headless-cli' ? 'Copied' : 'Copy --no-ui CLI'}
            </button>
          </div>
        </div>

        {serverConfig.networkInfo && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 font-mono text-[11px] tabular-nums">
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
              <span className="text-slate-400 block text-[10px]">Express Bind</span>
              <span className="text-white font-bold">
                {serverConfig.networkInfo.host}:{serverConfig.networkInfo.port} ({serverConfig.networkInfo.bindOrigin})
              </span>
            </div>
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
              <span className="text-slate-400 block text-[10px]">Reverse Proxy Path</span>
              <span className="text-teal-300 font-bold">
                {serverConfig.networkInfo.proxyBridgePath} → {serverConfig.networkInfo.bridgeConfiguredTarget || 'blocked'}
              </span>
            </div>
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
              <span className="text-slate-400 block text-[10px]">Runtime Context</span>
              <span className="text-slate-200 font-bold">
                {serverConfig.networkInfo.dockerOrLabDetected ? 'Container / Cloud Managed' : 'Local Workstation'}
              </span>
            </div>
          </div>
        )}

        <p className="text-xs text-slate-300 leading-relaxed">
          {lang === 'it'
            ? 'In locale Express e Vite ascoltano su 127.0.0.1 per default; in Docker/laboratorio usa --host 0.0.0.0 o HOST=0.0.0.0 (ascolto su tutte le interfacce: dal browser collegati sempre a http://127.0.0.1:3000 o all’IP del server, mai a 0.0.0.0). Il browser interroga il Sensor Bridge tramite /api/bridge senza triggerare letture hardware durante il refresh grafico; i protocolli Baseline v2 e P1.3 (3×30s) restano invariabili.'
            : 'Locally Express and Vite bind to 127.0.0.1 by default; in Docker or lab servers pass --host 0.0.0.0 or HOST=0.0.0.0 (listen-only across all interfaces; open http://127.0.0.1:3000 or the host LAN IP in your browser). The UI talks to Python Sensor Bridge via /api/bridge without polling hardware on UI refreshes, while Baseline v2 and P1.3 (3x30s) durations stay locked.'}
        </p>

        <pre className="bg-slate-950 p-4 rounded-xl border border-slate-800 text-[11px] font-mono text-teal-300 overflow-x-auto leading-relaxed">
{`# 1. Start Sensor Bridge on localhost (experiment-governed sampling + timestamps/actual_interval_s)
PYTHONPATH=casualwatt_core/src python3 -m casualwatt.cli bridge --host 127.0.0.1 --port 8765

# 2. Optional: expose Web UI in Docker / lab network (listen on 0.0.0.0)
HOST=0.0.0.0 npm run dev -- --host 0.0.0.0

# 3. Benchmark Headless Mode (--no-ui): zero chart updates, P1.3 (3x30s) or Baseline v2
npm run benchmark:headless -- --no-ui --mode single --model llama3.2:1b --baseline-protocol baseline-v2
npm run benchmark:headless -- --no-ui --mode single --model llama3.2:1b --baseline-protocol p1.3`}
        </pre>
      </div>

      {/* Ollama CORS Instructions */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl space-y-5">
        <h3 className="text-base font-bold text-white flex items-center gap-2">
          <Shield className="w-4 h-4 text-amber-400" />
          {lang === 'it' ? 'Abilitare CORS su Ollama (OLLAMA_ORIGINS="*")' : 'Enabling Browser Access on Ollama (CORS / OLLAMA_ORIGINS)'}
        </h3>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <div className="bg-slate-950 rounded-xl p-4 border border-slate-800">
            <div className="flex items-center justify-between mb-2">
              <span className="font-bold text-white">macOS / Linux CLI</span>
              <button
                onClick={() => copyToClipboard('OLLAMA_ORIGINS="*" OLLAMA_MAX_QUEUE=1 ollama serve', 'cli')}
                className="text-slate-400 hover:text-white flex items-center gap-1 font-mono text-[11px]"
              >
                {copiedCmd === 'cli' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                Copy
              </button>
            </div>
            <pre className="bg-slate-900 p-2.5 rounded-lg text-emerald-400 font-mono text-[11px] overflow-x-auto">
              OLLAMA_ORIGINS=&quot;*&quot; OLLAMA_MAX_QUEUE=1 ollama serve
            </pre>
          </div>

          <div className="bg-slate-950 rounded-xl p-4 border border-slate-800">
            <span className="font-bold text-white block mb-2">Windows 11 (Environment Variables)</span>
            <p className="text-slate-400 text-[11px] leading-relaxed">
              Imposta nelle Variabili d&apos;Ambiente Utente: <code>OLLAMA_ORIGINS=*</code> e <code>OLLAMA_MAX_QUEUE=1</code> (come richiesto dal protocollo per evitare code concorrenti durante la misura), quindi riavvia Ollama.
            </p>
          </div>
        </div>
      </div>

      {/* Suggested Models */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <Terminal className="w-4 h-4 text-teal-400" />
            {lang === 'it' ? 'Modelli Locali Consigliati (Migliori nei Test)' : 'Top Tested Local Models via Ollama CLI'}
          </h3>
          <span className="text-[11px] text-slate-400 font-mono">
            {lang === 'it' ? 'Selezionati dai risultati MAEF & NCAS' : 'Selected from MAEF & NCAS test results'}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          {[
            {
              name: lang === 'it' ? 'Qwen 3.5 4B (Top NCAS Held-Out)' : 'Qwen 3.5 4B (Top NCAS Held-Out)',
              sub:
                lang === 'it'
                  ? '~2.7 GB · 100% B5 (32/32, 547.8 J) · 480 J su llguidance'
                  : '~2.7 GB · 100% B5 (32/32, 547.8 J) · 480 J on llguidance',
              cmd: 'ollama pull qwen3.5:4b'
            },
            {
              name: lang === 'it' ? 'Qwen 3 0.6B Q6_K (Pareto Min-Energia)' : 'Qwen 3 0.6B Q6_K (Pareto Min-Energy)',
              sub:
                lang === 'it'
                  ? '~0.6 GB · Pareto #1 MAEF (182.6 J RAPL) & min-E NCAS (193.4 J)'
                  : '~0.6 GB · Pareto #1 MAEF (182.6 J RAPL) & min-E NCAS (193.4 J)',
              cmd: 'ollama pull hf.co/sigmanih/Qwen-Qwen3-0.6B-GGUF-Q6_K:latest'
            },
            {
              name: lang === 'it' ? 'Qwen 2.5 1.5B (Pareto Sub-2B)' : 'Qwen 2.5 1.5B (Pareto Sub-2B)',
              sub:
                lang === 'it'
                  ? '~1.0 GB · 62.5% B5 (20/32, 233.7 J, ECPC 373.9 J)'
                  : '~1.0 GB · 62.5% B5 (20/32, 233.7 J, ECPC 373.9 J)',
              cmd: 'ollama pull qwen2.5:1.5b'
            },
            {
              name: lang === 'it' ? 'Nemotron 3 Nano 4B (2° nei Test B5)' : 'Nemotron 3 Nano 4B (#2 in B5 Tests)',
              sub:
                lang === 'it'
                  ? '~2.8 GB · 87.5% B5 (28/32, 100% Label Acc.)'
                  : '~2.8 GB · 87.5% B5 (28/32, 100% Label Acc.)',
              cmd: 'ollama pull nemotron-3-nano:4b'
            }
          ].map((m, i) => (
            <div key={i} className="bg-slate-950 p-3 rounded-xl border border-slate-800 flex justify-between items-center gap-3">
              <div className="min-w-0">
                <span className="font-bold text-white block">{m.name}</span>
                <span className="text-[11px] text-slate-400">{m.sub}</span>
              </div>
              <button
                type="button"
                onClick={() => copyToClipboard(m.cmd, `pull-${i}`)}
                className="shrink-0 max-w-[210px] truncate text-xs px-2.5 py-1 bg-slate-900 hover:bg-slate-800 text-emerald-400 font-mono rounded-lg border border-slate-700 cursor-pointer"
                title={m.cmd}
              >
                {copiedCmd === `pull-${i}` ? (lang === 'it' ? 'Copiato!' : 'Copied!') : m.cmd}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
