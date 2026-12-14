import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Info,
  Play,
  RefreshCw,
  Square,
  Terminal
} from 'lucide-react';
import type { Language } from '../types';
import { OllamaService } from '../services/ollamaService';

export interface LlamaServerStatusSnapshot {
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
}

interface LlamaServerControlCardProps {
  lang: Language;
  installedOllamaModels?: string[];
  variant?: 'full' | 'compact';
  onStatusChange?: (status: LlamaServerStatusSnapshot) => void;
}

export const LlamaServerControlCard: React.FC<LlamaServerControlCardProps> = ({
  lang,
  installedOllamaModels = [],
  variant = 'full',
  onStatusChange
}) => {
  const isIt = lang === 'it';

  const defaultModel = useMemo(() => {
    const qwen = installedOllamaModels.find((m) => /qwen3\.5:4b/i.test(m));
    return qwen || 'qwen3.5:4b';
  }, [installedOllamaModels]);

  const [model, setModel] = useState<string>(defaultModel);
  const [port, setPort] = useState<number>(8081);
  const [ngl, setNgl] = useState<number>(0);
  const [status, setStatus] = useState<LlamaServerStatusSnapshot>({
    running: false,
    loading: false,
    managedByServer: false,
    pid: null,
    targetUrl: 'http://127.0.0.1:8081',
    model: defaultModel,
    activeModel: null,
    port: 8081,
    ctxSize: 8192,
    ngl: 0
  });
  const [isChecking, setIsChecking] = useState<boolean>(false);
  const [isStarting, setIsStarting] = useState<boolean>(false);
  const [isStopping, setIsStopping] = useState<boolean>(false);
  const [showPurposeDetails, setShowPurposeDetails] = useState<boolean>(variant === 'full');
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'warning' | 'error';
    message: string;
    suggestion?: string;
  } | null>(null);
  const [copiedCli, setCopiedCli] = useState<boolean>(false);

  const modelSuggestions = useMemo(() => {
    const base = ['qwen3.5:4b', ...installedOllamaModels];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of base) {
      const clean = item.trim();
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      out.push(clean);
    }
    return out;
  }, [installedOllamaModels]);

  const refreshStatus = useCallback(
    async (targetPort = port) => {
      setIsChecking(true);
      try {
        const res = await OllamaService.getLlamaServerStatus(targetPort);
        if (res) {
          const next: LlamaServerStatusSnapshot = {
            running: res.running,
            loading: res.loading,
            managedByServer: res.managedByServer,
            pid: res.pid,
            targetUrl: res.targetUrl,
            model: res.model,
            activeModel: res.activeModel,
            port: res.port,
            ctxSize: res.ctxSize,
            ngl: res.ngl
          };
          setStatus(next);
          onStatusChange?.(next);
          if (res.running) {
            setFeedback(null);
          }
        }
      } finally {
        setIsChecking(false);
      }
    },
    [onStatusChange, port]
  );

  useEffect(() => {
    void refreshStatus(port);
  }, [refreshStatus, port]);

  const handleStart = async () => {
    setIsStarting(true);
    setFeedback(null);
    try {
      const res = await OllamaService.startLlamaServer({
        model: model.trim() || 'qwen3.5:4b',
        port,
        ctxSize: 8192,
        ngl
      });
      await refreshStatus(port);
      if (res.ok && res.running) {
        setFeedback({
          type: 'success',
          message: res.alreadyRunning
            ? isIt
              ? `llama-server già attivo su ${res.targetUrl || `http://127.0.0.1:${port}`} (${res.activeModel || res.model || model}).`
              : `llama-server already running at ${res.targetUrl || `http://127.0.0.1:${port}`} (${res.activeModel || res.model || model}).`
            : isIt
              ? `llama-server avviato su ${res.targetUrl || `http://127.0.0.1:${port}`} (${res.activeModel || res.model || model}).`
              : `llama-server started at ${res.targetUrl || `http://127.0.0.1:${port}`} (${res.activeModel || res.model || model}).`
        });
      } else if (res.ok && res.loading) {
        setFeedback({
          type: 'warning',
          message: isIt
            ? 'llama-server avviato: il file GGUF è ancora in caricamento in memoria.'
            : 'llama-server started: GGUF checkpoint is still loading into memory.',
          suggestion: res.suggestion
        });
      } else {
        setFeedback({
          type: 'error',
          message:
            res.error ||
            (isIt ? 'Impossibile avviare llama-server automaticamente.' : 'Could not auto-start llama-server.'),
          suggestion: res.suggestion
        });
      }
    } finally {
      setIsStarting(false);
    }
  };

  const handleStop = async () => {
    setIsStopping(true);
    setFeedback(null);
    try {
      const res = await OllamaService.stopLlamaServer(port);
      await refreshStatus(port);
      if (res.ok && !res.running) {
        setFeedback({
          type: 'warning',
          message: isIt
            ? `llama-server arrestato (porta ${res.port || port}).`
            : `llama-server stopped (port ${res.port || port}).`
        });
      } else {
        setFeedback({
          type: 'error',
          message:
            res.error ||
            (isIt
              ? 'Impossibile arrestare llama-server automaticamente.'
              : 'Could not stop llama-server automatically.')
        });
      }
    } finally {
      setIsStopping(false);
    }
  };

  const isActive = status.running || status.loading;

  const handleToggleLlamaServer = () => {
    if (isActive) {
      void handleStop();
    } else {
      void handleStart();
    }
  };

  const cliCommand = `python scripts/start_llama_server.py --model ${model.trim() || 'qwen3.5:4b'} --port ${port} --ngl ${ngl}`;

  const handleCopyCli = () => {
    void navigator.clipboard.writeText(cliCommand);
    setCopiedCli(true);
    setTimeout(() => setCopiedCli(false), 1800);
  };

  const datalistId = `llama-server-models-${variant}`;

  if (variant === 'compact') {
    return (
      <div className="bg-slate-900/75 border border-slate-800 rounded-xl p-3.5 space-y-2.5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <div
              className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 mt-0.5 ${
                status.running
                  ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                  : 'bg-slate-950 border-slate-700 text-slate-400'
              }`}
            >
              <Cpu className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-bold text-white">
                  llama-server (llama.cpp · GBNF / llguidance)
                </span>
                <span
                  className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                    status.running
                      ? 'bg-cyan-950/70 border-cyan-500/40 text-cyan-300'
                      : status.loading
                        ? 'bg-amber-950/60 border-amber-500/40 text-amber-300'
                        : 'bg-slate-950 border-slate-700 text-slate-400'
                  }`}
                >
                  {status.running
                    ? `${status.activeModel || status.model} · ${status.targetUrl}`
                    : status.loading
                      ? isIt
                        ? 'Caricamento GGUF...'
                        : 'Loading GGUF...'
                      : isIt
                        ? `Offline (${status.targetUrl})`
                        : `Offline (${status.targetUrl})`}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                {isIt
                  ? 'Serve per eseguire la pipeline NCAS B5 con decodifica grammaticale nativa GBNF e llguidance (Lark) riusando automaticamente il file .gguf già scaricato in Ollama.'
                  : 'Used to run NCAS B5 with native GBNF and llguidance (Lark) grammar-constrained decoding by automatically reusing your local Ollama .gguf checkpoint.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input
              type="text"
              list={datalistId}
              value={model}
              onChange={(e) => setModel(e.target.value)}
              disabled={isStarting || status.running}
              aria-label={isIt ? 'Modello Ollama per llama-server' : 'Ollama model for llama-server'}
              placeholder="qwen3.5:4b"
              className="w-36 bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-100 focus:outline-none focus:border-cyan-500 disabled:opacity-60"
            />
            <datalist id={datalistId}>
              {modelSuggestions.map((tag) => (
                <option key={tag} value={tag} />
              ))}
            </datalist>

            <button
              type="button"
              onClick={handleToggleLlamaServer}
              disabled={isStarting || isStopping}
              title={
                isActive
                  ? isIt
                    ? `Arresta llama-server su ${status.targetUrl}`
                    : `Stop llama-server at ${status.targetUrl}`
                  : isIt
                    ? `Avvia llama-server su ${status.targetUrl}`
                    : `Start llama-server at ${status.targetUrl}`
              }
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer disabled:opacity-60 ${
                isActive
                  ? 'bg-rose-950/60 border border-rose-500/50 text-rose-200 hover:bg-rose-900/70'
                  : 'bg-cyan-500 hover:bg-cyan-400 text-slate-950'
              }`}
            >
              {isStarting || isStopping ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : isActive ? (
                <Square className="w-3.5 h-3.5" />
              ) : (
                <Play className="w-3.5 h-3.5" />
              )}
              <span>
                {isStarting
                  ? isIt
                    ? 'Avvio...'
                    : 'Starting...'
                  : isStopping
                    ? isIt
                      ? 'Arresto...'
                      : 'Stopping...'
                    : isActive
                      ? isIt
                        ? 'Arresta llama-server'
                        : 'Stop llama-server'
                      : isIt
                        ? 'Avvia llama-server'
                        : 'Start llama-server'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setShowPurposeDetails((v) => !v)}
              className="flex items-center gap-1 px-2 py-1.5 rounded-lg border border-slate-700 bg-slate-950 text-[11px] text-slate-300 hover:text-white cursor-pointer"
              title={isIt ? 'Mostra a cosa serve llama-server' : 'Show what llama-server is for'}
            >
              <Info className="w-3.5 h-3.5 text-cyan-400" />
              {isIt ? 'A cosa serve?' : 'What is it for?'}
            </button>

            <button
              type="button"
              onClick={() => void refreshStatus(port)}
              disabled={isChecking}
              className="p-1.5 rounded-lg border border-slate-700 bg-slate-950 text-slate-300 hover:text-white cursor-pointer disabled:opacity-50"
              title={isIt ? 'Verifica stato llama-server' : 'Check llama-server status'}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isChecking ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {showPurposeDetails && (
          <div className="bg-slate-950/85 border border-slate-800 rounded-lg p-3 text-[11px] text-slate-300 grid grid-cols-1 md:grid-cols-3 gap-2.5 leading-relaxed">
            <div>
              <strong className="text-cyan-300 block mb-0.5">
                {isIt ? '1. Decodifica vincolata GBNF & llguidance' : '1. Native GBNF & llguidance decoding'}
              </strong>
              {isIt
                ? 'Ollama applica solo JSON Schema standard; llama-server espone le grammatiche formali GBNF e il motore compilato llguidance usati in NCAS B5 per eliminare errori di schema e ridurre energia e latenza.'
                : 'Ollama only applies standard JSON Schema; llama-server exposes formal GBNF grammars and the compiled llguidance engine used in NCAS B5 to eliminate schema errors and lower energy and latency.'}
            </div>
            <div>
              <strong className="text-emerald-300 block mb-0.5">
                {isIt ? '2. Nessuna copia manuale del .gguf' : '2. Automatic Ollama .gguf reuse'}
              </strong>
              {isIt
                ? 'Il pulsante esegue scripts/start_llama_server.py: trova da solo llama-server e il blob .gguf principale di Ollama (saltando eventuali mmproj) su http://127.0.0.1:8081.'
                : 'The button runs scripts/start_llama_server.py: it auto-locates llama-server and your main Ollama .gguf blob (skipping mmproj files) on http://127.0.0.1:8081.'}
            </div>
            <div>
              <strong className="text-amber-300 block mb-0.5">
                {isIt ? '3. Opzionale per test Ollama standard' : '3. Optional for standard Ollama runs'}
              </strong>
              {isIt
                ? 'Non serve per i benchmark base su Ollama. Avvialo quando vuoi confrontare B5 su llama-server (GBNF / llguidance) nella scheda A/B o Batch.'
                : 'Not required for standard Ollama benchmarks. Start it when comparing B5 on llama-server (GBNF / llguidance) in A/B or Batch campaigns.'}
            </div>
          </div>
        )}

        {feedback && (
          <div
            className={`p-2.5 rounded-lg border text-xs flex items-start gap-2 ${
              feedback.type === 'success'
                ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
                : feedback.type === 'warning'
                  ? 'bg-amber-950/40 border-amber-500/40 text-amber-200'
                  : 'bg-rose-950/40 border-rose-500/40 text-rose-200'
            }`}
          >
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
            )}
            <div className="space-y-0.5">
              <div className="font-semibold">{feedback.message}</div>
              {feedback.suggestion && <div className="text-[11px] opacity-90 font-mono">{feedback.suggestion}</div>}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-xl space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
        <div className="flex items-start gap-4">
          <div
            className={`w-12 h-12 rounded-2xl border flex items-center justify-center shrink-0 ${
              status.running
                ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                : 'bg-cyan-500/10 border-cyan-500/30 text-cyan-400'
            }`}
          >
            <Cpu className="w-6 h-6" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-black text-white">
                {isIt
                  ? 'Avvio Automatico llama-server (llama.cpp · GBNF / llguidance)'
                  : 'Automatic llama-server Launcher (llama.cpp · GBNF / llguidance)'}
              </h3>
              <span
                className={`px-2 py-0.5 rounded text-[11px] font-mono border ${
                  status.running
                    ? 'bg-cyan-950/70 border-cyan-500/40 text-cyan-300'
                    : status.loading
                      ? 'bg-amber-950/60 border-amber-500/40 text-amber-300'
                      : 'bg-slate-950 border-slate-700 text-slate-400'
                }`}
              >
                {status.running
                  ? isIt
                    ? `Attivo · ${status.activeModel || status.model}`
                    : `Running · ${status.activeModel || status.model}`
                  : status.loading
                    ? isIt
                      ? 'Caricamento modello...'
                      : 'Loading model...'
                    : 'Offline'}
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-1 leading-relaxed max-w-2xl">
              {isIt
                ? 'Avvia con un clic il server locale llama.cpp su http://127.0.0.1:8081 tramite scripts/start_llama_server.py, individuando automaticamente l’eseguibile llama-server e il file .gguf principale già scaricato in Ollama.'
                : 'Start a local llama.cpp server on http://127.0.0.1:8081 in one click via scripts/start_llama_server.py, automatically locating llama-server and the main .gguf blob already downloaded by Ollama.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleToggleLlamaServer}
            disabled={isStarting || isStopping}
            title={
              isActive
                ? isIt
                  ? `Arresta llama-server su ${status.targetUrl}`
                  : `Stop llama-server at ${status.targetUrl}`
                : isIt
                  ? `Avvia llama-server su ${status.targetUrl}`
                  : `Start llama-server at ${status.targetUrl}`
            }
            className={`flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer disabled:opacity-60 ${
              isActive
                ? 'bg-rose-950/60 border border-rose-500/50 text-rose-200 hover:bg-rose-900/70'
                : 'bg-cyan-500 hover:bg-cyan-400 text-slate-950 shadow-lg shadow-cyan-500/20'
            }`}
          >
            {isStarting || isStopping ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : isActive ? (
              <Square className="w-3.5 h-3.5" />
            ) : (
              <Play className="w-3.5 h-3.5" />
            )}
            <span>
              {isStarting
                ? isIt
                  ? 'Avvio llama-server...'
                  : 'Starting llama-server...'
                : isStopping
                  ? isIt
                    ? 'Arresto llama-server...'
                    : 'Stopping llama-server...'
                  : isActive
                    ? isIt
                      ? 'Arresta llama-server'
                      : 'Stop llama-server'
                    : isIt
                      ? 'Avvia llama-server'
                      : 'Start llama-server'}
            </span>
          </button>
        </div>
      </div>

      {/* Clear "A cosa serve" section */}
      <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-4 space-y-2.5">
        <div className="flex items-center gap-2 text-xs font-bold text-cyan-300">
          <Info className="w-4 h-4 shrink-0" />
          <span>{isIt ? 'A cosa serve llama-server in CasualWatt / NCAS?' : 'What is llama-server used for in CasualWatt / NCAS?'}</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs text-slate-300 leading-relaxed">
          <div className="bg-slate-900/70 border border-slate-800/80 rounded-lg p-3">
            <div className="font-bold text-white mb-1">
              {isIt ? 'Decodifica vincolata GBNF & llguidance' : 'Native GBNF & llguidance grammars'}
            </div>
            <p className="text-[11px] text-slate-400">
              {isIt
                ? 'Permette alla pipeline neuro-simbolica NCAS (B5) di vincolare l’output direttamente sui logit tramite grammatiche GBNF o motore compilato llguidance (Lark), riducendo energia lorda (−15,6%) e latenza (−15,1%) rispetto a GBNF tradizionale.'
                : 'Enables the NCAS (B5) neuro-symbolic pipeline to constrain generation directly on logits via GBNF or compiled llguidance (Lark) grammars, reducing gross energy (−15.6%) and latency (−15.1%) vs standard GBNF.'}
            </p>
          </div>
          <div className="bg-slate-900/70 border border-slate-800/80 rounded-lg p-3">
            <div className="font-bold text-white mb-1">
              {isIt ? 'Riuso automatico del .gguf di Ollama' : 'Automatic Ollama .gguf discovery'}
            </div>
            <p className="text-[11px] text-slate-400">
              {isIt
                ? 'Evita di dover cercare manualmente il percorso del blob .gguf o di duplicare i pesi su disco: lo script individua il binario su Windows, Linux o macOS e carica il checkpoint principale di Ollama (escludendo eventuali mmproj).'
                : 'No need to locate GGUF blobs manually or duplicate model weights: the script finds llama-server on Windows, Linux, or macOS and loads Ollama’s main checkpoint (skipping mmproj files).'}
            </p>
          </div>
          <div className="bg-slate-900/70 border border-slate-800/80 rounded-lg p-3">
            <div className="font-bold text-white mb-1">
              {isIt ? 'Quando va avviato' : 'When to start it'}
            </div>
            <p className="text-[11px] text-slate-400">
              {isIt
                ? 'È opzionale per i test standard con Ollama. Avvialo quando vuoi eseguire confronti B5 su llama-server (GBNF / llguidance) in NCAS o campagne CLI su http://127.0.0.1:8081 (con -ngl 0 per metrologia CPU EMI/RAPL).'
                : 'Optional for standard Ollama tests. Start it when running NCAS B5 comparisons on llama-server (GBNF / llguidance) or CLI campaigns against http://127.0.0.1:8081 (-ngl 0 for CPU EMI/RAPL metrology).'}
            </p>
          </div>
        </div>
      </div>

      {/* Compact launch parameters */}
      <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
        <div className="sm:col-span-5">
          <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 mb-1">
            {isIt ? 'Modello Ollama da caricare (.gguf)' : 'Ollama Model to Load (.gguf)'}
          </label>
          <input
            type="text"
            list={datalistId}
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder="qwen3.5:4b"
            className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2 text-xs font-mono text-white focus:outline-none focus:border-cyan-500"
          />
          <datalist id={datalistId}>
            {modelSuggestions.map((tag) => (
              <option key={tag} value={tag} />
            ))}
          </datalist>
        </div>

        <div className="sm:col-span-3">
          <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 mb-1">
            {isIt ? 'Porta locale (127.0.0.1)' : 'Local Port (127.0.0.1)'}
          </label>
          <input
            type="number"
            min={1024}
            max={65535}
            value={port}
            onChange={(e) => setPort(Number(e.target.value) || 8081)}
            className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3.5 py-2 text-xs font-mono text-white focus:outline-none focus:border-cyan-500"
          />
        </div>

        <div className="sm:col-span-2">
          <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 mb-1">
            GPU Layers (-ngl)
          </label>
          <select
            value={ngl}
            onChange={(e) => setNgl(Number(e.target.value))}
            className="w-full bg-slate-950 border border-slate-700 rounded-xl px-3 py-2 text-xs font-mono text-white focus:outline-none focus:border-cyan-500"
          >
            <option value={0}>0 (CPU EMI/RAPL)</option>
            <option value={99}>99 (GPU Offload)</option>
          </select>
        </div>

        <div className="sm:col-span-2">
          <button
            type="button"
            onClick={() => void refreshStatus(port)}
            disabled={isChecking}
            className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-slate-700 bg-slate-950 hover:border-cyan-500/50 text-slate-200 text-xs font-bold h-[34px] cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isChecking ? 'animate-spin' : ''}`} />
            {isIt ? 'Stato' : 'Status'}
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border text-xs flex items-start gap-2.5 ${
            feedback.type === 'success'
              ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
              : feedback.type === 'warning'
                ? 'bg-amber-950/40 border-amber-500/40 text-amber-200'
                : 'bg-rose-950/40 border-rose-500/40 text-rose-200'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
          )}
          <div className="space-y-1">
            <div className="font-semibold">{feedback.message}</div>
            {feedback.suggestion && (
              <div className="text-[11px] opacity-90 font-mono leading-relaxed">{feedback.suggestion}</div>
            )}
          </div>
        </div>
      )}

      {/* Copyable equivalent CLI command */}
      <div className="bg-slate-950 rounded-xl p-3.5 border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Terminal className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
          <code className="text-[11px] font-mono text-cyan-300 truncate">{cliCommand}</code>
        </div>
        <button
          type="button"
          onClick={handleCopyCli}
          className="shrink-0 text-slate-300 hover:text-white flex items-center gap-1.5 px-2.5 py-1 bg-slate-900 rounded-lg border border-slate-700 font-mono text-[11px] cursor-pointer"
        >
          {copiedCli ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
          {copiedCli ? (isIt ? 'Copiato' : 'Copied') : isIt ? 'Copia CLI' : 'Copy CLI'}
        </button>
      </div>
    </div>
  );
};
