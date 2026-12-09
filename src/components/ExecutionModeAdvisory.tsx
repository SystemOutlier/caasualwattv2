import React, { useState } from 'react';
import { Terminal, Copy, Check, ShieldCheck, Info } from 'lucide-react';
import { BaselineProtocolId, Language, ServerNetworkInfo } from '../types';

interface ExecutionModeAdvisoryProps {
  lang: Language;
  context: 'bench' | 'comparator';
  baselineProtocol?: BaselineProtocolId;
  headlessCommand: string;
  networkInfo?: ServerNetworkInfo | null;
  bridgeConnected: boolean;
}

export const ExecutionModeAdvisory: React.FC<ExecutionModeAdvisoryProps> = ({
  lang,
  context,
  baselineProtocol = 'baseline_v2',
  headlessCommand,
  networkInfo,
  bridgeConnected
}) => {
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(headlessCommand);
    setCopied(true);
    setTimeout(() => setCopied(false), 180);
  };

  const protocolLabel =
    baselineProtocol === 'baseline_legacy_v1'
      ? 'Legacy v1 (3×30s Pre)'
      : 'Baseline Bilanciata';

  return (
    <div className="bg-slate-900/80 border border-slate-800 rounded-xl px-4 py-3 text-xs text-slate-300 space-y-2.5">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 font-mono font-semibold text-amber-300 whitespace-nowrap">
            <Info className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            {lang === 'it' ? 'Modalità Live Interattiva' : 'Live Interactive Mode'}
          </span>
          <span className="text-slate-500" aria-hidden="true">·</span>
          <span className="inline-flex items-center gap-1 text-emerald-300 font-mono whitespace-nowrap">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            {protocolLabel}
          </span>
          <span className="text-slate-500" aria-hidden="true">·</span>
          <span className="text-slate-400 font-mono tabular-nums whitespace-nowrap">
            {networkInfo
              ? `Bind ${networkInfo.host}:${networkInfo.port} (${networkInfo.bindOrigin})`
              : 'Bind 127.0.0.1:3000'}
          </span>
          <span className="text-slate-500" aria-hidden="true">·</span>
          <span className="text-slate-400 font-mono whitespace-nowrap">
            {bridgeConnected ? 'Bridge: Experiment-Governed' : 'Wattage: Physics Model'}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setExpanded(prev => !prev)}
            className="px-2.5 py-1 rounded-lg bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-300 font-medium whitespace-nowrap transition-colors"
          >
            {expanded
              ? (lang === 'it' ? 'Nascondi dettagli' : 'Hide details')
              : (lang === 'it' ? 'Modalità Benchmark (--no-ui)' : 'Benchmark Mode (--no-ui)')}
          </button>
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-slate-950 hover:bg-slate-800 border border-emerald-500/40 text-emerald-300 font-mono font-semibold whitespace-nowrap transition-colors"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            {copied
              ? (lang === 'it' ? 'Copiato' : 'Copied')
              : (lang === 'it' ? 'Copia comando --no-ui' : 'Copy --no-ui CLI')}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="pt-2.5 border-t border-slate-800/80 space-y-2 text-[11px] text-slate-400 leading-relaxed">
          <p>
            {lang === 'it'
              ? context === 'bench'
                ? 'In modalità Live il rendering del browser e il server Express contribuiscono al rumore di fondo dell’host locale; il campionamento hardware non viene mai attivato da refresh grafici ma solo dentro begin/finish della sessione, senza mai ridurre la durata del protocollo di baseline.'
                : 'In modalità Live la dashboard confronta candidati e mostra la frontiera di Pareto in tempo reale. Per misure riproducibili ad alta precisione senza aggiornamenti grafici continui e con tracciamento completo di processi, timestamp UTC e intervalli effettivi, esegui il launcher Benchmark headless.'
              : context === 'bench'
                ? 'In Live mode browser rendering and the Express server contribute to local host background noise; hardware sampling only executes within session begin/finish boundaries and baseline protocol durations remain locked.'
                : 'In Live mode the dashboard streams real-time Pareto comparisons. For publication-grade reproducible measurements without continuous UI rendering overhead and full process/interval provenance, run the headless Benchmark launcher.'}
          </p>
          <div className="bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 font-mono text-[11px] text-teal-300 overflow-x-auto flex items-center gap-2">
            <Terminal className="w-3.5 h-3.5 text-teal-400 shrink-0" />
            <span>{headlessCommand}</span>
          </div>
        </div>
      )}
    </div>
  );
};
