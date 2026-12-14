import React, { useEffect, useRef } from 'react';
import { Terminal, Copy, Check, Trash2, ArrowDownCircle } from 'lucide-react';

export interface TerminalLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'phase' | 'telemetry' | 'success' | 'warn' | 'error';
  message: string;
  detail?: string;
}

export interface TerminalProgressState {
  done: number;
  total: number;
  label?: string;
  passed?: number;
  failed?: number;
  indeterminate?: boolean;
}

interface ExecutionTerminalProps {
  title?: string;
  logs: TerminalLogEntry[];
  isRunning: boolean;
  progress?: TerminalProgressState | null;
  onClear?: () => void;
  maxHeight?: string;
}

export const ExecutionTerminal: React.FC<ExecutionTerminalProps> = ({
  title = 'casualwatt-cli ~ live execution stream',
  logs,
  isRunning,
  progress,
  onClear,
  maxHeight = 'max-h-72'
}) => {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = React.useState(false);
  const [autoScroll, setAutoScroll] = React.useState(true);

  useEffect(() => {
    if (autoScroll && bodyRef.current) {
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
    }
  }, [logs, autoScroll]);

  const handleCopy = () => {
    const rawText = logs
      .map(l => `[${l.timestamp}] [${l.level.toUpperCase()}] ${l.message}${l.detail ? ` | ${l.detail}` : ''}`)
      .join('\n');
    navigator.clipboard.writeText(rawText);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const getLevelColor = (level: TerminalLogEntry['level']) => {
    switch (level) {
      case 'phase':
        return 'text-purple-400 bg-purple-950/60 border-purple-800/60';
      case 'telemetry':
        return 'text-amber-300 bg-amber-950/60 border-amber-800/60';
      case 'success':
        return 'text-emerald-400 bg-emerald-950/60 border-emerald-800/60';
      case 'warn':
        return 'text-amber-400 bg-amber-950/60 border-amber-800/60';
      case 'error':
        return 'text-rose-400 bg-rose-950/60 border-rose-800/60';
      case 'info':
      default:
        return 'text-cyan-400 bg-cyan-950/60 border-cyan-800/60';
    }
  };

  const showProgress = Boolean(progress && (isRunning || progress.total > 0));
  const pct =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.done / progress.total) * 100))
      : 0;

  return (
    <div className="bg-slate-950 border border-slate-800 rounded-2xl shadow-2xl overflow-hidden font-mono text-xs">
      {/* Terminal Header Chrome */}
      <div className="bg-slate-900/90 border-b border-slate-800/90 px-4 py-2.5 flex items-center justify-between">
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex items-center gap-1.5 mr-2 shrink-0">
            <span className="w-2.5 h-2.5 rounded-full bg-rose-500/80 inline-block" />
            <span className="w-2.5 h-2.5 rounded-full bg-amber-500/80 inline-block" />
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500/80 inline-block" />
          </div>
          <Terminal className="w-3.5 h-3.5 text-slate-400 shrink-0" />
          <span className="text-[11px] font-bold text-slate-300 tracking-wide truncate max-w-xs sm:max-w-md">
            {title}
          </span>
          {isRunning && (
            <span className="flex items-center gap-1 text-[10px] text-amber-400 bg-amber-500/10 border border-amber-500/30 px-2 py-0.5 rounded-full animate-pulse ml-2 shrink-0">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
              LIVE
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 text-slate-400 text-[11px] shrink-0">
          <button
            type="button"
            onClick={() => setAutoScroll(!autoScroll)}
            className={`p-1 rounded hover:text-white transition-colors ${autoScroll ? 'text-emerald-400' : 'text-slate-500'}`}
            title={autoScroll ? 'Auto-scroll enabled' : 'Auto-scroll paused'}
          >
            <ArrowDownCircle className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleCopy}
            className="p-1 rounded hover:text-white transition-colors"
            title="Copy logs"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
          </button>
          {onClear && (
            <button
              type="button"
              onClick={onClear}
              className="p-1 rounded hover:text-rose-400 transition-colors"
              title="Clear logs"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Integrated Progress Bar */}
      {showProgress && progress && (
        <div className="px-4 py-2.5 bg-slate-900/55 border-b border-slate-800/90 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="text-slate-200 truncate max-w-full sm:max-w-[65%]">
              {progress.label || (isRunning ? 'In esecuzione...' : 'Completato')}
            </span>
            <div className="flex items-center gap-2.5 tabular-nums shrink-0">
              {typeof progress.passed === 'number' && (
                <span className="text-emerald-400 font-bold">PASS {progress.passed}</span>
              )}
              {typeof progress.failed === 'number' && progress.failed > 0 && (
                <span className="text-rose-400 font-bold">FAIL {progress.failed}</span>
              )}
              {progress.total > 0 && (
                <span className="text-cyan-300 font-bold">
                  {progress.done}/{progress.total} ({pct}%)
                </span>
              )}
            </div>
          </div>
          <div className="w-full h-2 bg-slate-950 rounded-full overflow-hidden border border-slate-800">
            <div
              className={`h-full transition-all duration-300 ${
                isRunning ? 'bg-gradient-to-r from-emerald-500 via-teal-400 to-cyan-400' : 'bg-emerald-500'
              } ${progress.indeterminate && isRunning ? 'animate-pulse' : ''}`}
              style={{ width: `${progress.indeterminate && isRunning && pct < 15 ? 35 : pct}%` }}
            />
          </div>
        </div>
      )}

      {/* Terminal Body */}
      <div
        ref={bodyRef}
        className={`p-4 ${maxHeight} overflow-y-auto space-y-1.5 text-[11px] leading-relaxed selection:bg-emerald-500 selection:text-slate-950`}
      >
        {logs.length === 0 ? (
          <div className="text-slate-600 italic py-2 flex items-center gap-2">
            <span className="text-emerald-500 font-bold">casualwatt:~$</span>
            <span>ready for execution...</span>
          </div>
        ) : (
          logs.map((log) => (
            <div key={log.id} className="flex items-start gap-2 group hover:bg-slate-900/40 px-1 py-0.5 rounded transition-colors">
              <span className="text-slate-500 select-none shrink-0 font-mono text-[10px]">
                {log.timestamp}
              </span>
              <span className={`px-1.5 py-0.2 rounded border text-[9px] font-bold uppercase shrink-0 font-mono ${getLevelColor(log.level)}`}>
                {log.level}
              </span>
              <div className="text-slate-200 flex-1 break-words">
                <span>{log.message}</span>
                {log.detail && (
                  <span className="text-slate-400 text-[10px] ml-1.5 font-mono block sm:inline">
                    ↳ {log.detail}
                  </span>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
