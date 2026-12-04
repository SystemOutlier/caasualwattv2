import React, { useEffect, useRef } from 'react';
import { Terminal, Copy, Check, Trash2, ArrowDownCircle } from 'lucide-react';

export interface TerminalLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'phase' | 'telemetry' | 'success' | 'warn' | 'error';
  message: string;
  detail?: string;
}

interface ExecutionTerminalProps {
  title?: string;
  logs: TerminalLogEntry[];
  isRunning: boolean;
  onClear?: () => void;
  maxHeight?: string;
}

export const ExecutionTerminal: React.FC<ExecutionTerminalProps> = ({
  title = 'casualwatt-cli ~ live execution stream',
  logs,
  isRunning,
  onClear,
  maxHeight = 'max-h-72'
}) => {
  const bottomRef = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = React.useState(false);
  const [autoScroll, setAutoScroll] = React.useState(true);

  useEffect(() => {
    if (autoScroll && bottomRef.current) {
      bottomRef.current.scrollIntoView({ behavior: 'smooth' });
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

  return (
    <div className="bg-slate-950 border border-slate-800 rounded-2xl shadow-2xl overflow-hidden font-mono text-xs">
      {/* Terminal Header Chrome */}
      <div className="bg-slate-900/90 border-b border-slate-800/90 px-4 py-2.5 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5 mr-2">
            <span className="w-2.5 h-2.5 rounded-full bg-rose-500/80 inline-block" />
            <span className="w-2.5 h-2.5 rounded-full bg-amber-500/80 inline-block" />
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500/80 inline-block" />
          </div>
          <Terminal className="w-3.5 h-3.5 text-slate-400" />
          <span className="text-[11px] font-bold text-slate-300 tracking-wide truncate max-w-xs sm:max-w-md">
            {title}
          </span>
          {isRunning && (
            <span className="flex items-center gap-1 text-[10px] text-amber-400 bg-amber-500/10 border border-amber-500/30 px-2 py-0.5 rounded-full animate-pulse ml-2">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
              LIVE
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 text-slate-400 text-[11px]">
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

      {/* Terminal Body */}
      <div className={`p-4 ${maxHeight} overflow-y-auto space-y-1.5 text-[11px] leading-relaxed selection:bg-emerald-500 selection:text-slate-950`}>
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
              <div className="text-slate-200 flex-1 break-all">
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
        <div ref={bottomRef} />
      </div>
    </div>
  );
};
